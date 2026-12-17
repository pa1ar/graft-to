/**
 * Craft API client for fetching documents and blocks.
 * Runs in the browser; requests go through the 1ar.io Craft proxy, which forwards the API key in headers and stores nothing.
 */

import type {
  CraftAPIConfig,
  CraftDocument,
  CraftBlock,
  GraphBuildOptions,
  GraphData,
  GraphBuildStreamingOptions,
  GraphNode,
  GraphLink,
  DocumentMetadata,
  GraphUpdateResult,
  GraphBuildResult,
} from './types';
import { buildGraphData, calculateNodeColor, extractLinksFromBlock, rebuildNodeRelationships, extractBlockLinks, extractTagsFromBlock } from './parser';
import {
  getRateAwareIntervalMs,
  getRetryDelayMs,
  isRetriableStatus,
  readRateLimitState,
  shouldPauseForRateLimit,
} from './request-policy';

export class CraftAPIError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public response?: any
  ) {
    super(message);
    this.name = 'CraftAPIError';
  }
}

export interface GraphBuildFailure {
  documentId: string;
  documentTitle: string;
  error: unknown;
}

export class CraftGraphBuildError extends Error {
  constructor(public failures: GraphBuildFailure[]) {
    const first = failures[0];
    const suffix = failures.length > 1 ? ` and ${failures.length - 1} more` : '';
    super(`Graph sync stopped after Craft failed for "${first?.documentTitle ?? 'Unknown document'}"${suffix}. The previous cache was preserved.`);
    this.name = 'CraftGraphBuildError';
  }
}

export interface CraftFetcherTuning {
  minRequestIntervalMs?: number;
  maxRetries?: number;
  backoffBaseMs?: number;
  random?: () => number;
  fetch?: typeof fetch;
}

// max parallel requests to avoid rate limiting
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 750;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BACKOFF_BASE_MS = 500;

function abortError(): Error {
  const error = new Error('Operation aborted');
  error.name = 'AbortError';
  return error;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  if (ms <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * detect which documents were added, modified, or deleted by comparing
 * cached metadata against the current document list from the API.
 */
export function detectDocumentChanges(
  cachedMetadata: DocumentMetadata[],
  currentDocuments: Array<{ id: string; title: string; lastModifiedAt?: string }>
): { added: string[]; modified: string[]; deleted: string[] } {
  const currentDocMap = new Map(currentDocuments.map(doc => [doc.id, doc]));
  const cachedDocMap = new Map(cachedMetadata.map(doc => [doc.id, doc]));

  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const doc of currentDocuments) {
    const cached = cachedDocMap.get(doc.id);
    if (!cached) {
      added.push(doc.id);
    } else {
      const hasTimestampChange =
        (doc.lastModifiedAt && cached.lastModifiedAt && doc.lastModifiedAt !== cached.lastModifiedAt) ||
        (doc.lastModifiedAt && !cached.lastModifiedAt) ||
        (!doc.lastModifiedAt && cached.lastModifiedAt);

      const hasTitleChange = doc.title !== cached.title;

      if (hasTimestampChange || hasTitleChange) {
        modified.push(doc.id);
      }
    }
  }

  for (const cachedDoc of cachedMetadata) {
    if (!currentDocMap.has(cachedDoc.id)) {
      deleted.push(cachedDoc.id);
    }
  }

  return { added, modified, deleted };
}

export class CraftGraphFetcher {
  private config: CraftAPIConfig;
  private onProgress?: (current: number, total: number, message: string) => void;
  private cooldownUntil = 0;
  private nextRequestAt = 0;
  private requestIntervalMs: number;
  private readonly minRequestIntervalMs: number;
  private readonly maxRetries: number;
  private readonly backoffBaseMs: number;
  private readonly random: () => number;
  private readonly fetchFn: typeof fetch;

  constructor(config: CraftAPIConfig, tuning: CraftFetcherTuning = {}) {
    this.config = config;
    this.minRequestIntervalMs = tuning.minRequestIntervalMs ?? DEFAULT_MIN_REQUEST_INTERVAL_MS;
    this.requestIntervalMs = this.minRequestIntervalMs;
    this.maxRetries = tuning.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.backoffBaseMs = tuning.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.random = tuning.random ?? Math.random;
    this.fetchFn = tuning.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async waitForRequestSlot(signal?: AbortSignal): Promise<void> {
    const now = Date.now();
    const scheduledAt = Math.max(now, this.cooldownUntil, this.nextRequestAt);
    this.nextRequestAt = scheduledAt + this.requestIntervalMs;

    if (scheduledAt > now) {
      await sleep(scheduledAt - now, signal);
    }

    if (this.cooldownUntil > Date.now()) {
      const waitMs = this.cooldownUntil - Date.now();
      this.onProgress?.(0, 0, `Craft API cooling down (${Math.ceil(waitMs / 1000)}s)...`);
      await sleep(waitMs, signal);
    }
  }

  private updateRateLimitPolicy(headers: Headers): void {
    const state = readRateLimitState(headers);
    this.requestIntervalMs = getRateAwareIntervalMs(state, this.minRequestIntervalMs);

    if (shouldPauseForRateLimit(state) && state.resetAfterMs !== undefined) {
      this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + state.resetAfterMs);
    }
  }

  private async fetchWithRetry(
    url: string,
    init: RequestInit,
    signal?: AbortSignal,
    retries = this.maxRetries
  ): Promise<Response> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      await this.waitForRequestSlot(signal);

      try {
        const response = await this.fetchFn(url, { ...init, signal });
        this.updateRateLimitPolicy(response.headers);

        if (response.ok || !isRetriableStatus(response.status) || attempt === retries) {
          return response;
        }

        const delay = getRetryDelayMs(response, attempt, this.backoffBaseMs, this.random);
        this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + delay);
        this.onProgress?.(0, 0, `Craft API ${response.status}, retrying in ${Math.ceil(delay / 1000)}s...`);
        console.warn(`[API] ${response.status}, retrying in ${delay}ms (${retries - attempt} retries left)`);
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
        lastError = error;
        if (attempt === retries) throw error;

        const delay = Math.round(
          this.backoffBaseMs * Math.pow(2, attempt) * (0.8 + this.random() * 0.4)
        );
        this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + delay);
        this.onProgress?.(0, 0, `Craft API unavailable, retrying in ${Math.ceil(delay / 1000)}s...`);
        console.warn(`[API] Network error, retrying in ${delay}ms (${retries - attempt} retries left)`, error);
      }
    }

    throw lastError;
  }

  private async fetchAPI<T>(
    endpoint: string,
    params: Record<string, string> = {},
    signal?: AbortSignal,
    retries = this.maxRetries
  ): Promise<T> {
    let url: string;
    let headers: Record<string, string>;

    if (typeof window === 'undefined') {
      // direct mode (Bun tests, scripts) — call Craft API directly
      if (!this.config.apiKey) throw new Error('API key required for direct mode');
      const directUrl = new URL(this.config.baseUrl + endpoint);
      Object.entries(params).forEach(([key, value]) => {
        directUrl.searchParams.append(key, value);
      });
      url = directUrl.toString();
      headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.config.apiKey}`,
      };
    } else {
      // browser mode — go through CORS proxy
      const proxyUrl = new URL('/api/graft/craft' + endpoint, window.location.origin);
      Object.entries(params).forEach(([key, value]) => {
        proxyUrl.searchParams.append(key, value);
      });
      url = proxyUrl.toString();
      headers = {
        'Content-Type': 'application/json',
        'x-craft-url': this.config.baseUrl,
      };
      if (this.config.apiKey) {
        headers['x-craft-key'] = this.config.apiKey;
      }
    }

    const response = await this.fetchWithRetry(url, { headers }, signal, retries);

    if (!response.ok) {
      const errorText = await response.text();
      // try to extract details from proxy JSON wrapper
      let details = errorText;
      try {
        const parsed = JSON.parse(errorText);
        if (parsed.details) details = parsed.details;
      } catch { /* raw text */ }
      throw new CraftAPIError(
        `API request failed (${response.status}): ${details.slice(0, 200)}`,
        response.status,
        details
      );
    }

    return response.json();
  }

  /**
   * Fetch all documents with a single API call.
   * No location filter = returns ALL documents in the space.
   */
  async fetchAllDocuments(fetchMetadata = true, signal?: AbortSignal): Promise<CraftDocument[]> {
    const params: Record<string, string> = {};
    if (fetchMetadata) {
      params.fetchMetadata = 'true';
    }
    
    console.log('[Fetch] Getting all documents with single API call...');
    const response = await this.fetchAPI<any>('/documents', params, signal);
    
    const docs = response.items || response.documents || response;
    if (!Array.isArray(docs)) {
      console.warn('[Fetch] Unexpected response format:', response);
      return [];
    }
    
    // Extract spaceId from first document if available
    if (docs.length > 0 && docs[0].clickableLink && typeof window !== 'undefined') {
      const match = docs[0].clickableLink.match(/spaceId=([^&]+)/);
      if (match) {
        localStorage.setItem('craft_space_id', match[1]);
      }
    }
    
    console.log(`[Fetch] Got ${docs.length} documents in single call`);
    return docs;
  }

  /**
   * Legacy method - redirects to optimized version
   * @deprecated Use fetchAllDocuments instead
   */
  async fetchDocuments(fetchMetadata = true): Promise<CraftDocument[]> {
    return this.fetchAllDocuments(fetchMetadata);
  }

  async fetchSpaceId(): Promise<string | null> {
    // Try to get from localStorage first
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('craft_space_id');
      if (stored) return stored;
    }

    try {
      // PRIMARY METHOD: Try fetching a document with metadata to get clickableLink
      // This is the most reliable way to get spaceId
      try {
        const documentsResponse = await this.fetchAPI<any>('/documents', { 
          location: 'unsorted',
          fetchMetadata: 'true'
        });
        
        if (documentsResponse.items && Array.isArray(documentsResponse.items) && documentsResponse.items.length > 0) {
          const firstDoc = documentsResponse.items[0];
          
          // Extract spaceId from clickableLink
          if (firstDoc.clickableLink) {
            const match = firstDoc.clickableLink.match(/spaceId=([^&]+)/);
            if (match) {
              const spaceId = match[1];
              if (typeof window !== 'undefined') {
                localStorage.setItem('craft_space_id', spaceId);
              }
              console.log('[SpaceId] Extracted from clickableLink:', spaceId);
              return spaceId;
            }
          }
          
          // Fallback: check if spaceId is directly in the document object
          if (firstDoc.spaceId) {
            const spaceId = String(firstDoc.spaceId);
            if (typeof window !== 'undefined') {
              localStorage.setItem('craft_space_id', spaceId);
            }
            return spaceId;
          }
        }
      } catch (err) {
        console.warn('[SpaceId] Failed to fetch documents:', err);
      }

      // Check folders endpoint for spaceId
      const foldersResponse = await this.fetchAPI<any>('/folders');
      
      // Check various possible locations for spaceId in the response
      if (foldersResponse.spaceId) {
        const spaceId = String(foldersResponse.spaceId);
        if (typeof window !== 'undefined') {
          localStorage.setItem('craft_space_id', spaceId);
        }
        return spaceId;
      }

      // Check if spaceId is in the response structure
      if (foldersResponse.space?.id) {
        const spaceId = String(foldersResponse.space.id);
        if (typeof window !== 'undefined') {
          localStorage.setItem('craft_space_id', spaceId);
        }
        return spaceId;
      }

      // Check if spaceId is in items (some APIs nest it)
      if (foldersResponse.items && Array.isArray(foldersResponse.items) && foldersResponse.items.length > 0) {
        const firstItem = foldersResponse.items[0];
        if (firstItem.spaceId) {
          const spaceId = String(firstItem.spaceId);
          if (typeof window !== 'undefined') {
            localStorage.setItem('craft_space_id', spaceId);
          }
          return spaceId;
        }
      }

      // Try to extract from API URL
      const apiUrl = this.config.baseUrl;
      // Check if spaceId is in URL path
      const spaceIdMatch = apiUrl.match(/\/spaces\/([a-f0-9-]+)/i);
      if (spaceIdMatch) {
        const spaceId = spaceIdMatch[1];
        if (typeof window !== 'undefined') {
          localStorage.setItem('craft_space_id', spaceId);
        }
        return spaceId;
      }

      // Check if spaceId is a query parameter
      try {
        const url = new URL(apiUrl);
        const spaceIdParam = url.searchParams.get('spaceId');
        if (spaceIdParam) {
          if (typeof window !== 'undefined') {
            localStorage.setItem('craft_space_id', spaceIdParam);
          }
          return spaceIdParam;
        }
      } catch {
        // Invalid URL, ignore
      }
    } catch (error) {
      console.warn('[SpaceId] Failed to fetch spaceId:', error);
    }

    return null;
  }

  private async fetchAPIPut<T>(
    endpoint: string,
    body: unknown,
    signal?: AbortSignal,
    retries = this.maxRetries
  ): Promise<T> {
    let url: string;
    let headers: Record<string, string>;

    if (typeof window === 'undefined') {
      // direct mode (Bun tests, scripts)
      if (!this.config.apiKey) throw new Error('API key required for direct mode');
      url = this.config.baseUrl + endpoint;
      headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.config.apiKey}`,
      };
    } else {
      // browser mode — go through CORS proxy
      const proxyUrl = new URL('/api/graft/craft' + endpoint, window.location.origin);
      url = proxyUrl.toString();
      headers = {
        'Content-Type': 'application/json',
        'x-craft-url': this.config.baseUrl,
      };
      if (this.config.apiKey) {
        headers['x-craft-key'] = this.config.apiKey;
      }
    }

    const response = await this.fetchWithRetry(url, {
      method: 'PUT',
      headers,
      body: JSON.stringify(body),
    }, signal, retries);

    if (!response.ok) {
      const errorText = await response.text();
      // try to extract details from proxy JSON wrapper
      let details = errorText;
      try {
        const parsed = JSON.parse(errorText);
        if (parsed.details) details = parsed.details;
      } catch { /* raw text */ }
      console.error(`[API] PUT ${endpoint} failed (${response.status}):`, details);
      throw new CraftAPIError(
        `API PUT request failed (${response.status}): ${details.slice(0, 200)}`,
        response.status,
        details
      );
    }

    return response.json();
  }

  /**
   * Update blocks in Craft. Accepts an array of partial block objects (id + fields to update).
   * The Craft API only updates provided fields.
   */
  async updateBlocks(
    blocks: Array<{ id: string; markdown: string }>,
    signal?: AbortSignal
  ): Promise<void> {
    await this.fetchAPIPut<unknown>('/blocks', { blocks }, signal);
  }

  /**
   * Search Craft for all documents containing a given tag path.
   * Uses the /documents/search endpoint with a regex so results are always fresh,
   * not dependent on the potentially stale in-memory graph data.
   * Also finds all nested child tags (e.g. searching "corp" returns docs with #corp/sub too).
   */
  async findDocumentsWithTag(tagPath: string, signal?: AbortSignal): Promise<string[]> {
    // Escape special regex chars in the tag path (handles slashes)
    const escaped = tagPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // RE2-compatible: match #tagPath followed by a non-tag char, "/" (child), or end of string
    // no lookahead — consuming the boundary char is fine since this is search-only
    const regex = `#${escaped}([^a-zA-Z0-9_/]|/|$)`;

    try {
      const response = await this.fetchAPI<any>('/documents/search', { regexps: regex }, signal);
      const items: any[] = response.items || [];
      const docIds = [...new Set(items.map((item: any) => item.documentId).filter(Boolean))];
      console.log(`[TagRename] Search found ${docIds.length} documents with tag #${tagPath}`);
      return docIds;
    } catch (err) {
      console.warn(`[TagRename] Search for #${tagPath} failed, falling back to graph data:`, err);
      return [];
    }
  }

  async fetchBlocks(documentId: string, maxDepth = -1, signal?: AbortSignal): Promise<CraftBlock[]> {
    const response = await this.fetchAPI<any>('/blocks', {
      id: documentId,
      maxDepth: maxDepth.toString(),
    }, signal);
    
    // Handle array response
    if (Array.isArray(response)) {
      return response;
    }
    
    // Handle single block object (root page) - wrap it in an array
    if (response && response.id && response.type) {
      return [response];
    }
    
    // Handle object with blocks property
    if (response && Array.isArray(response.blocks)) {
      return response.blocks;
    }
    
    throw new CraftAPIError(
      `Unexpected blocks response format for document ${documentId}`,
      undefined,
      response
    );
  }

  async fetchBlocksParallel(
    documents: CraftDocument[],
    maxDepth = -1,
    concurrency = DEFAULT_CONCURRENCY,
    onProgress?: (completed: number, total: number, message: string) => void
  ): Promise<Map<string, CraftBlock[]>> {
    const results = new Map<string, CraftBlock[]>();
    const queue = [...documents];
    let completed = 0;
    
    const worker = async () => {
      while (queue.length > 0) {
        const doc = queue.shift();
        if (!doc) break;
        
        try {
          const blocks = await this.fetchBlocks(doc.id, maxDepth);
          results.set(doc.id, blocks);
        } catch (error) {
          console.warn(`Failed to fetch blocks for document ${doc.id}:`, error);
          results.set(doc.id, []);
        }
        
        completed++;
        onProgress?.(
          completed,
          documents.length,
          `Loading ${doc.title || 'Untitled'} (${completed}/${documents.length})...`
        );
      }
    };
    
    await Promise.all(
      Array(Math.min(concurrency, documents.length))
        .fill(0)
        .map(() => worker())
    );
    
    return results;
  }

  async fetchFolders(
    signal?: AbortSignal,
    throwOnError = false
  ): Promise<import('./types').CraftFolder[]> {
    try {
      console.log('[Fetch] Getting folder structure...');
      const response = await this.fetchAPI<import('./types').CraftFolderResponse>('/folders', {}, signal);

      const folders = response.items || [];
      if (!Array.isArray(folders)) {
        console.warn('[Fetch] Unexpected folders response:', response);
        return [];
      }

      console.log(`[Fetch] Got ${folders.length} top-level folders`);
      return folders;
    } catch (error) {
      console.warn('[Fetch] Failed to fetch folders:', error);
      if (throwOnError) throw error;
      return [];
    }
  }

  private async buildDocumentToFolderMap(
    folders: import('./types').CraftFolder[],
    signal?: AbortSignal,
    onProgress?: (current: number, total: number, message: string) => void,
    throwOnError = false
  ): Promise<Map<string, string>> {
    const docToFolder = new Map<string, string>();

    // Flatten folder hierarchy to get all folder IDs
    const allFolders: import('./types').CraftFolder[] = [];
    const flattenFolders = (folders: import('./types').CraftFolder[]) => {
      for (const folder of folders) {
        allFolders.push(folder);
        if (folder.folders && folder.folders.length > 0) {
          flattenFolders(folder.folders);
        }
      }
    };
    flattenFolders(folders);

    // filter out built-in locations that need `location` param instead of `folderId`
    const builtInLocationIds = new Set(['unsorted', 'daily_notes', 'trash', 'templates']);
    const realFolders = allFolders.filter(f => !builtInLocationIds.has(f.id));

    // built-in locations to fetch (skip trash)
    const builtInLocations = ['daily_notes', 'unsorted', 'templates'];
    const total = realFolders.length + builtInLocations.length;
    let current = 0;

    // fetch documents for built-in locations using `location` param
    for (const location of builtInLocations) {
      current++;
      const displayName = location === 'daily_notes' ? 'Daily Notes' :
                          location === 'unsorted' ? 'Unsorted' : 'Templates';
      onProgress?.(current, total, `Mapping ${displayName}...`);

      try {
        const response = await this.fetchAPI<any>('/documents', {
          location
        }, signal);

        const docs = response.items || [];
        for (const doc of docs) {
          docToFolder.set(doc.id, `location:${location}`);
        }
      } catch (error) {
        console.warn(`[Fetch] Failed to fetch documents for location ${location}:`, error);
        if (throwOnError) throw error;
      }
    }

    // fetch documents for each real folder
    for (const folder of realFolders) {
      current++;
      onProgress?.(current, total, `Mapping folder ${current}/${total}...`);

      try {
        // GET /documents?folderId={folderId}
        const response = await this.fetchAPI<any>('/documents', {
          folderId: folder.id
        }, signal);

        const docs = response.items || [];
        for (const doc of docs) {
          docToFolder.set(doc.id, folder.id);
        }
      } catch (error) {
        console.warn(`[Fetch] Failed to fetch documents for folder ${folder.id}:`, error);
        if (throwOnError) throw error;
      }
    }

    return docToFolder;
  }

  private addFolderNodesToGraph(
    graphData: import('./types').GraphData,
    folders: import('./types').CraftFolder[],
    docToFolderMap: Map<string, string>
  ): import('./types').GraphData {
    const nodesMap = new Map(graphData.nodes.map(n => [n.id, n]));
    const links = [...graphData.links];

    // Flatten folder hierarchy
    const allFolders: Array<import('./types').CraftFolder & { fullPath: string }> = [];
    const flattenFolders = (folders: import('./types').CraftFolder[], parentPath = '') => {
      for (const folder of folders) {
        const fullPath = parentPath ? `${parentPath}/${folder.name}` : folder.name;
        allFolders.push({ ...folder, fullPath });
        if (folder.folders && folder.folders.length > 0) {
          flattenFolders(folder.folders, fullPath);
        }
      }
    };
    flattenFolders(folders);

    // Create nodes for built-in locations (daily_notes, unsorted, templates)
    const builtInLocations = [
      { id: 'location:daily_notes', title: 'Daily Notes', color: '#f472b6' },  // pink
      { id: 'location:unsorted', title: 'Unsorted', color: '#a78bfa' },        // purple
      { id: 'location:templates', title: 'Templates', color: '#fbbf24' },      // yellow
    ];

    for (const location of builtInLocations) {
      const docsInLocation = Array.from(docToFolderMap.entries())
        .filter(([_, fid]) => fid === location.id)
        .map(([docId, _]) => docId);

      if (docsInLocation.length === 0) continue;

      nodesMap.set(location.id, {
        id: location.id,
        title: location.title,
        type: 'folder',
        linkCount: 0,
        color: location.color,
        nodeSize: 2,
        metadata: {
          folderPath: location.title,
          isBuiltInLocation: true,
        },
      });

      // Create links from location to documents
      for (const docId of docsInLocation) {
        if (nodesMap.has(docId)) {
          links.push({ source: location.id, target: docId });
        }
      }
    }

    // Create folder nodes (star topology)
    for (const folder of allFolders) {
      // skip built-in location IDs
      if (folder.id === 'unsorted' || folder.id === 'daily_notes' ||
          folder.id === 'trash' || folder.id === 'templates') continue;

      const docsInFolder = Array.from(docToFolderMap.entries())
        .filter(([_, fid]) => fid === folder.id)
        .map(([docId, _]) => docId);

      if (docsInFolder.length === 0) continue;

      const folderId = `folder:${folder.id}`;

      nodesMap.set(folderId, {
        id: folderId,
        title: folder.fullPath,
        type: 'folder',
        linkCount: 0,
        color: '#60a5fa',
        nodeSize: 2,
        metadata: {
          folderPath: folder.fullPath,
        },
      });

      // Create links from folder to documents
      for (const docId of docsInFolder) {
        if (nodesMap.has(docId)) {
          links.push({ source: folderId, target: docId });
        }
      }
    }

    // Recalculate link counts
    const linkCounts = new Map<string, number>();
    for (const link of links) {
      const sourceId = typeof link.source === 'object' ? (link.source as any).id : link.source;
      const targetId = typeof link.target === 'object' ? (link.target as any).id : link.target;
      linkCounts.set(sourceId, (linkCounts.get(sourceId) || 0) + 1);
      linkCounts.set(targetId, (linkCounts.get(targetId) || 0) + 1);
    }

    nodesMap.forEach((node, id) => {
      node.linkCount = linkCounts.get(id) || node.linkCount || 0;
    });

    return {
      nodes: Array.from(nodesMap.values()),
      links,
    };
  }

  async buildGraphStreaming(options: GraphBuildStreamingOptions = {}): Promise<GraphData> {
    const {
      maxDepth = -1,
      excludeDeleted = true,
      callbacks,
    } = options;

    callbacks?.onProgress?.(0, 0, 'Fetching documents...');
    
    const allDocuments = await this.fetchDocuments();
    const documents = excludeDeleted
      ? allDocuments.filter(doc => !doc.deleted)
      : allDocuments;

    callbacks?.onProgress?.(0, documents.length, `Found ${documents.length} documents`);

    const nodesMap = new Map<string, GraphNode>();
    const linksMap = new Map<string, Set<string>>();
    const blockToDocMap = new Map<string, string>();
    
    for (const doc of documents) {
      nodesMap.set(doc.id, {
        id: doc.id,
        title: doc.title || 'Untitled',
        type: 'document',
        linkCount: 0,
        clickableLink: doc.clickableLink,
      });
      blockToDocMap.set(doc.id, doc.id);
    }
    
    callbacks?.onNodesReady?.(Array.from(nodesMap.values()));

    const blocksMap = new Map<string, CraftBlock[]>();
    const queue = [...documents];
    let completed = 0;
    const concurrency = DEFAULT_CONCURRENCY;
    const discoveredLinks: GraphLink[] = [];
    
    const addBlocksToMap = (docId: string, blocks: CraftBlock[]) => {
      for (const block of blocks) {
        blockToDocMap.set(block.id, docId);
        if (block.content) {
          addBlocksToMap(docId, block.content);
        }
      }
    };
    
    const worker = async () => {
      while (queue.length > 0) {
        const doc = queue.shift();
        if (!doc) break;
        
        try {
          const blocks = await this.fetchBlocks(doc.id, maxDepth);
          blocksMap.set(doc.id, blocks);
          addBlocksToMap(doc.id, blocks);
          
          const newLinks: GraphLink[] = [];
          const newNodes: GraphNode[] = [];
          
          for (const block of blocks) {
            const links = extractLinksFromBlock(block);
            
            if (links.length > 0) {
              if (!linksMap.has(doc.id)) {
                linksMap.set(doc.id, new Set());
              }
              
              for (const targetId of links) {
                const targetDocId = blockToDocMap.get(targetId) || targetId;
                
                linksMap.get(doc.id)!.add(targetDocId);
                
                if (!nodesMap.has(targetDocId)) {
                  const targetDoc = documents.find(d => d.id === targetDocId);
                  
                  if (targetDoc || blockToDocMap.has(targetId)) {
                    const newNode: GraphNode = {
                      id: targetDocId,
                      title: targetDoc?.title || `Unknown ${targetDocId}`,
                      type: targetDoc ? 'document' : 'block',
                      linkCount: 0,
                      clickableLink: targetDoc?.clickableLink,
                    };
                    nodesMap.set(targetDocId, newNode);
                    newNodes.push(newNode);
                  }
                }
                
                if (doc.id !== targetDocId && nodesMap.has(targetDocId)) {
                  newLinks.push({ source: doc.id, target: targetDocId });
                }
              }
            }
          }
          
          if (newLinks.length > 0 || newNodes.length > 0) {
            discoveredLinks.push(...newLinks);
            
            const validLinks = newLinks.filter(link => 
              nodesMap.has(link.source) && nodesMap.has(link.target)
            );
            
            if (validLinks.length > 0 || newNodes.length > 0) {
              callbacks?.onLinksDiscovered?.(validLinks, newNodes.length > 0 ? newNodes : undefined);
            }
          }
        } catch (error) {
          console.warn(`Failed to fetch blocks for document ${doc.id}:`, error);
          blocksMap.set(doc.id, []);
        }
        
        completed++;
        callbacks?.onProgress?.(
          completed,
          documents.length,
          `Loading ${doc.title || 'Untitled'} (${completed}/${documents.length})...`
        );
      }
    };
    
    await Promise.all(
      Array(Math.min(concurrency, documents.length))
        .fill(0)
        .map(() => worker())
    );

    callbacks?.onProgress?.(documents.length, documents.length, 'Finalizing graph...');

    let graphData = buildGraphData(documents, blocksMap);

    for (const node of graphData.nodes) {
      if (node.type !== 'tag' && node.type !== 'folder') {
        node.color = calculateNodeColor(node.linkCount);
      }
    }

    // Rebuild node relationships to ensure linksTo and linkedFrom are up to date
    graphData = rebuildNodeRelationships(graphData);

    callbacks?.onComplete?.(graphData);

    return graphData;
  }

  async buildGraph(options: GraphBuildOptions = {}): Promise<GraphData> {
    const {
      maxDepth = -1,
      excludeDeleted = true,
      onProgress,
    } = options;

    onProgress?.(0, 0, 'Fetching documents...');
    
    const allDocuments = await this.fetchDocuments();
    const documents = excludeDeleted
      ? allDocuments.filter(doc => !doc.deleted)
      : allDocuments;

    onProgress?.(0, documents.length, `Found ${documents.length} documents`);

    const blocksMap = await this.fetchBlocksParallel(
      documents,
      maxDepth,
      10,
      onProgress
    );

    onProgress?.(documents.length, documents.length, 'Building graph...');

    const graphData = buildGraphData(documents, blocksMap);

    const documentNodes = graphData.nodes.filter(n => n.type === 'document');
    console.log('[Graph] Built graph with', documentNodes.length, 'document nodes,', graphData.links.length, 'links');

    for (const node of graphData.nodes) {
      if (node.type !== 'tag' && node.type !== 'folder') {
        node.color = calculateNodeColor(node.linkCount);
      }
    }

    onProgress?.(
      documents.length,
      documents.length,
      `Complete: ${documentNodes.length} documents, ${graphData.links.length} links`
    );

    return graphData;
  }

  async buildGraphIncremental(
    cachedMetadata: DocumentMetadata[],
    cachedGraphData: GraphData,
    options: GraphBuildStreamingOptions = {}
  ): Promise<GraphUpdateResult> {
    const { maxDepth = -1, callbacks } = options;

    callbacks?.onProgress?.(0, 0, 'Checking for updates...');

    const currentDocuments = await this.fetchDocuments(true);
    const currentDocMap = new Map(currentDocuments.map(doc => [doc.id, doc]));

    const { added, modified, deleted } = detectDocumentChanges(cachedMetadata, currentDocuments);
    const hasChanges = added.length > 0 || modified.length > 0 || deleted.length > 0;
    
    // Build fresh document metadata
    const documentMetadata: DocumentMetadata[] = currentDocuments
      .filter(doc => !doc.deleted)
      .map(doc => ({
        id: doc.id,
        title: doc.title,
        lastModifiedAt: doc.lastModifiedAt,
        createdAt: doc.createdAt,
        deleted: doc.deleted,
      }));
    
    if (!hasChanges) {
      callbacks?.onProgress?.(0, 0, 'Already up to date');
      callbacks?.onComplete?.(cachedGraphData);
      return {
        hasChanges: false,
        added: [],
        modified: [],
        deleted: [],
        graphData: cachedGraphData,
        documentMetadata,
      };
    }
    
    console.log('[Incremental] Changes detected:', { 
      added: added.length, 
      modified: modified.length, 
      deleted: deleted.length,
      totalCached: cachedMetadata.length,
      totalCurrent: currentDocuments.length
    });
    
    if (modified.length > 0) {
      const cachedDocMap = new Map(cachedMetadata.map(doc => [doc.id, doc]));
      console.log('[Incremental] Modified documents:', modified.slice(0, 5).map(id => {
        const current = currentDocMap.get(id);
        const cached = cachedDocMap.get(id);
        return {
          id,
          title: current?.title,
          currentModified: current?.lastModifiedAt,
          cachedModified: cached?.lastModifiedAt,
        };
      }));
    }
    
    let nodesMap = new Map(cachedGraphData.nodes.map(n => [n.id, { ...n }]));
    let linksArray = [...cachedGraphData.links];
    
    if (deleted.length > 0) {
      callbacks?.onProgress?.(0, deleted.length + added.length + modified.length, 'Removing deleted documents...');
      
      for (const docId of deleted) {
        nodesMap.delete(docId);
        linksArray = linksArray.filter(link => link.source !== docId && link.target !== docId);
      }
    }
    
    const docsToFetch = [...added, ...modified];
    const blockToDocMap = new Map<string, string>();
    
    for (const [nodeId, node] of nodesMap) {
      if (node.type === 'document') {
        blockToDocMap.set(nodeId, nodeId);
      }
    }
    
    const addBlocksToMap = (docId: string, blocks: CraftBlock[]) => {
      for (const block of blocks) {
        blockToDocMap.set(block.id, docId);
        if (block.content) {
          addBlocksToMap(docId, block.content);
        }
      }
    };
    
    if (docsToFetch.length > 0) {
      const totalWork = docsToFetch.length;
      let completed = 0;
      
      for (const docId of docsToFetch) {
        const doc = currentDocMap.get(docId);
        if (!doc) continue;
        
        callbacks?.onProgress?.(
          completed + 1,
          totalWork,
          `Updating ${doc.title || 'Untitled'}...`
        );
        
        try {
          const blocks = await this.fetchBlocks(docId, maxDepth);
          addBlocksToMap(docId, blocks);
          
          linksArray = linksArray.filter(link => link.source !== docId);
          
          if (!nodesMap.has(docId)) {
            const newNode: GraphNode = {
              id: docId,
              title: doc.title || 'Untitled',
              type: 'document',
              linkCount: 0,
              clickableLink: doc.clickableLink,
            };
            nodesMap.set(docId, newNode);
            callbacks?.onNodesReady?.([newNode]);
          } else {
            const existingNode = nodesMap.get(docId)!;
            existingNode.title = doc.title || 'Untitled';
            existingNode.clickableLink = doc.clickableLink;
          }
          
          const newLinks: GraphLink[] = [];
          const newNodes: GraphNode[] = [];
          
          for (const block of blocks) {
            const links = extractLinksFromBlock(block);
            
            for (const targetId of links) {
              const targetDocId = blockToDocMap.get(targetId) || targetId;
              
              if (!nodesMap.has(targetDocId)) {
                const targetDoc = currentDocuments.find(d => d.id === targetDocId);
                
                if (targetDoc || blockToDocMap.has(targetId)) {
                  const newNode: GraphNode = {
                    id: targetDocId,
                    title: targetDoc?.title || `Unknown ${targetDocId}`,
                    type: targetDoc ? 'document' : 'block',
                    linkCount: 0,
                    clickableLink: targetDoc?.clickableLink,
                  };
                  nodesMap.set(targetDocId, newNode);
                  newNodes.push(newNode);
                }
              }
              
              if (docId !== targetDocId && nodesMap.has(targetDocId)) {
                newLinks.push({ source: docId, target: targetDocId });
              }
            }
          }
          
          if (newLinks.length > 0 || newNodes.length > 0) {
            linksArray.push(...newLinks);
            
            const validLinks = newLinks.filter(link => 
              nodesMap.has(link.source) && nodesMap.has(link.target)
            );
            
            if (newNodes.length > 0) {
              callbacks?.onNodesReady?.(newNodes);
            }
            if (validLinks.length > 0) {
              callbacks?.onLinksDiscovered?.(validLinks, newNodes.length > 0 ? newNodes : undefined);
            }
          }
        } catch (error) {
          console.warn(`Failed to fetch blocks for document ${docId}:`, error);
        }
        
        completed++;
      }
    }
    
    callbacks?.onProgress?.(docsToFetch.length, docsToFetch.length, 'Recalculating graph...');
    
    const linkCounts = new Map<string, number>();
    for (const link of linksArray) {
      const sourceId = typeof link.source === 'object' ? (link.source as any).id : link.source;
      const targetId = typeof link.target === 'object' ? (link.target as any).id : link.target;
      linkCounts.set(sourceId, (linkCounts.get(sourceId) || 0) + 1);
      linkCounts.set(targetId, (linkCounts.get(targetId) || 0) + 1);
    }
    
    const nodesArray = Array.from(nodesMap.values()).map(node => ({
      ...node,
      linkCount: linkCounts.get(node.id) || 0,
      color: calculateNodeColor(linkCounts.get(node.id) || 0),
    }));
    
    let finalGraphData: GraphData = {
      nodes: nodesArray,
      links: linksArray,
    };
    
    // Rebuild node relationships to ensure linksTo and linkedFrom are up to date
    finalGraphData = rebuildNodeRelationships(finalGraphData);
    
    callbacks?.onComplete?.(finalGraphData);
    
    return {
      hasChanges: true,
      added,
      modified,
      deleted,
      graphData: finalGraphData,
      documentMetadata,
    };
  }

  /**
   * Discover all document links using a single search API call.
   * Returns a map of documentId -> array of target block IDs.
   */
  async discoverLinksViaSearch(): Promise<Map<string, string[]>> {
    const linksMap = new Map<string, string[]>();
    
    try {
      console.log('[Search] Discovering links via search...');
      const response = await this.fetchAPI<any>('/documents/search', {
        regexps: 'block://',
      });
      
      const items = response.items || [];
      console.log(`[Search] Found ${items.length} search results with block links`);
      
      for (const item of items) {
        const documentId = item.documentId;
        const markdown = item.markdown || '';
        
        // Extract all block:// links from the markdown snippet
        const links = extractBlockLinks(markdown);
        
        if (links.length > 0) {
          // Merge with existing links for this document
          const existing = linksMap.get(documentId) || [];
          const combined = [...new Set([...existing, ...links])];
          linksMap.set(documentId, combined);
        }
      }
      
      console.log(`[Search] Extracted links from ${linksMap.size} documents`);
    } catch (error) {
      console.warn('[Search] Failed to discover links via search:', error);
    }
    
    return linksMap;
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.fetchDocuments();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Optimized graph building:
   * 1. Single call to fetch all documents with metadata
   * 2. Parallel fetch of blocks for all documents
   * 3. Extract links and build graph
   */
  async buildGraphOptimized(options: GraphBuildStreamingOptions = {}): Promise<GraphBuildResult> {
    const {
      maxDepth = -1,
      excludeDeleted = true,
      callbacks,
      signal,
      includeTags = false,
      includeFolders = false
    } = options;

    // store callback for rate limit messages
    this.onProgress = callbacks?.onProgress;

    if (signal?.aborted) {
      throw new Error('Operation aborted');
    }

    callbacks?.onProgress?.(0, 0, 'Fetching documents...');

    // Step 1: Fetch all documents in a single call
    const allDocuments = await this.fetchAllDocuments(true, signal);

    const documents = excludeDeleted
      ? allDocuments.filter(doc => !doc.deleted)
      : allDocuments;

    // Sort documents by createdAt for chronological display (oldest first)
    documents.sort((a, b) => {
      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return aTime - bTime;
    });

    callbacks?.onProgress?.(0, documents.length, `Found ${documents.length} documents`);

    // Build document metadata for caching
    const documentMetadata: DocumentMetadata[] = documents.map(doc => ({
      id: doc.id,
      title: doc.title,
      lastModifiedAt: doc.lastModifiedAt,
      createdAt: doc.createdAt,
      deleted: doc.deleted,
    }));

    // Step 2: Create nodes from documents (sorted chronologically)
    const nodesMap = new Map<string, GraphNode>();
    const blockToDocMap = new Map<string, string>();

    for (const doc of documents) {
      nodesMap.set(doc.id, {
        id: doc.id,
        title: doc.title || 'Untitled',
        type: 'document',
        linkCount: 0,
        clickableLink: doc.clickableLink,
        createdAt: doc.createdAt,
        lastModifiedAt: doc.lastModifiedAt,
      });
      blockToDocMap.set(doc.id, doc.id);
    }

    callbacks?.onNodesReady?.(Array.from(nodesMap.values()));

    // Step 2.5: Fetch folders if enabled
    let folders: import('./types').CraftFolder[] = [];
    let docToFolderMap = new Map<string, string>();

    if (includeFolders) {
      callbacks?.onProgress?.(0, 0, 'Fetching folder structure...');
      folders = await this.fetchFolders(signal, true);

      if (folders.length > 0) {
          docToFolderMap = await this.buildDocumentToFolderMap(
            folders,
            signal,
            callbacks?.onProgress,
            true
          );
      }
    }

    // Step 3: Fetch blocks for all documents in parallel
    const linksMap = new Map<string, Set<string>>();
    const tagToDocumentsMap = new Map<string, Set<string>>();
    const blocksMap = new Map<string, CraftBlock[]>();
    let completed = 0;
    const total = documents.length;
    const failures: GraphBuildFailure[] = [];

    const addBlocksToMap = (docId: string, blocks: CraftBlock[]) => {
      for (const block of blocks) {
        blockToDocMap.set(block.id, docId);
        if (block.content) {
          addBlocksToMap(docId, block.content);
        }
      }
    };

    const concurrency = DEFAULT_CONCURRENCY;
    const queue = [...documents];

    const worker = async () => {
      while (queue.length > 0 && failures.length === 0) {
        if (signal?.aborted) {
          break;
        }
        
        const doc = queue.shift();
        if (!doc) break;

        try {
          const blocks = await this.fetchBlocks(doc.id, maxDepth, signal);
          if (signal?.aborted) break;

          addBlocksToMap(doc.id, blocks);
          blocksMap.set(doc.id, blocks);

          // Extract links from blocks
          const docLinks = new Set<string>();
          for (const block of blocks) {
            const links = extractLinksFromBlock(block);
            for (const targetId of links) {
              const targetDocId = blockToDocMap.get(targetId) || targetId;
              if (doc.id !== targetDocId) {
                docLinks.add(targetDocId);
              }
            }
          }

          // Extract tags from blocks if enabled
          if (includeTags) {
            const docTags = new Set<string>();
            for (const block of blocks) {
              const tags = extractTagsFromBlock(block);
              tags.forEach(tag => docTags.add(tag));
            }

            // Map tags to documents
            docTags.forEach(tag => {
              if (!tagToDocumentsMap.has(tag)) {
                tagToDocumentsMap.set(tag, new Set());
              }
              tagToDocumentsMap.get(tag)!.add(doc.id);
            });
          }

          if (docLinks.size > 0) {
            linksMap.set(doc.id, docLinks);

            // Emit links as they're discovered
            const newLinks = Array.from(docLinks)
              .filter(targetId => nodesMap.has(targetId))
              .map(targetId => ({ source: doc.id, target: targetId }));

            if (newLinks.length > 0) {
              callbacks?.onLinksDiscovered?.(newLinks);
            }
          }
        } catch (error) {
          console.warn(`[Graph] Failed to fetch blocks for ${doc.id}:`, error);
          failures.push({
            documentId: doc.id,
            documentTitle: doc.title || 'Untitled',
            error,
          });
        }

        completed++;
        if (!signal?.aborted) {
          callbacks?.onProgress?.(completed, total, `Loading ${doc.title || 'Untitled'} (${completed}/${total})...`);
        }
      }
    };

    await Promise.all(
      Array(Math.min(concurrency, documents.length))
        .fill(0)
        .map(() => worker())
    );

    if (signal?.aborted) {
      throw new Error('Operation aborted');
    }

    if (failures.length > 0) {
      throw new CraftGraphBuildError(failures);
    }

    // Step 4: Create tag nodes if enabled
    if (includeTags && tagToDocumentsMap.size > 0) {
      callbacks?.onProgress?.(0, 0, 'Creating tag nodes...');

      for (const [tagPath, documentIds] of tagToDocumentsMap.entries()) {
        const tagId = `tag:${tagPath}`;

        nodesMap.set(tagId, {
          id: tagId,
          title: `#${tagPath}`,
          type: 'tag',
          linkCount: 0,
          color: '#34d399',
          nodeSize: 2,
          metadata: {
            tagPath,
            isNestedTag: tagPath.includes('/'),
          },
        });

        // Create links from tag to all documents
        if (!linksMap.has(tagId)) {
          linksMap.set(tagId, new Set());
        }
        for (const docId of documentIds) {
          linksMap.get(tagId)!.add(docId);
        }
      }
    }

    // Hierarchy links: parent tag → child tag
    if (includeTags) {
      for (const tagPath of tagToDocumentsMap.keys()) {
        if (!tagPath.includes('/')) continue;
        const parentPath = tagPath.split('/').slice(0, -1).join('/');
        const parentId = `tag:${parentPath}`;
        const childId = `tag:${tagPath}`;
        if (nodesMap.has(parentId) && nodesMap.has(childId)) {
          if (!linksMap.has(parentId)) linksMap.set(parentId, new Set());
          linksMap.get(parentId)!.add(childId);
        }
      }
    }

    // Step 5: Build final graph
    const links: GraphLink[] = [];
    const discoveredLinks: GraphLink[] = [];

    for (const [source, targets] of linksMap.entries()) {
      const sourceNode = nodesMap.get(source);
      if (sourceNode) {
        sourceNode.linksTo = Array.from(targets);
      }

      for (const target of targets) {
        if (source !== target && nodesMap.has(target)) {
          const link = { source, target };
          links.push(link);
          discoveredLinks.push(link);

          const targetNode = nodesMap.get(target);
          if (sourceNode) sourceNode.linkCount++;
          if (targetNode) {
            targetNode.linkCount++;
            if (!targetNode.linkedFrom) targetNode.linkedFrom = [];
            targetNode.linkedFrom.push(source);
          }
        }
      }
    }

    // Emit links discovered
    if (discoveredLinks.length > 0) {
      callbacks?.onLinksDiscovered?.(discoveredLinks);
    }

    // Apply colors and finalize
    for (const node of nodesMap.values()) {
      if (node.type !== 'tag' && node.type !== 'folder') {
        node.color = calculateNodeColor(node.linkCount);
      }
    }

    let graphData: GraphData = {
      nodes: Array.from(nodesMap.values()),
      links,
    };

    // Add folders if enabled
    if (includeFolders && folders.length > 0) {
      callbacks?.onProgress?.(0, 0, 'Adding folder nodes...');
      graphData = this.addFolderNodesToGraph(graphData, folders, docToFolderMap);
    }

    graphData = rebuildNodeRelationships(graphData);

    callbacks?.onProgress?.(documents.length, documents.length, 'Complete');
    callbacks?.onComplete?.(graphData);

    return { graphData, documentMetadata };
  }

  /**
   * Incremental graph update - only fetches documents modified since last sync.
   */
  async buildGraphIncrementalOptimized(
    cachedMetadata: DocumentMetadata[],
    cachedGraphData: GraphData,
    options: GraphBuildStreamingOptions = {}
  ): Promise<GraphUpdateResult> {
    const { maxDepth = -1, callbacks, signal, includeTags = false } = options;

    // store callback for rate limit messages
    this.onProgress = callbacks?.onProgress;

    if (signal?.aborted) {
      throw new Error('Operation aborted');
    }

    callbacks?.onProgress?.(0, 0, 'Checking for updates...');

    // Fetch current documents
    const currentDocuments = await this.fetchAllDocuments(true, signal);
    const currentDocMap = new Map(currentDocuments.map(doc => [doc.id, doc]));

    const { added, modified, deleted } = detectDocumentChanges(cachedMetadata, currentDocuments);
    const hasChanges = added.length > 0 || modified.length > 0 || deleted.length > 0;

    // Build fresh document metadata for caching
    const documentMetadata: DocumentMetadata[] = currentDocuments
      .filter(doc => !doc.deleted)
      .map(doc => ({
        id: doc.id,
        title: doc.title,
        lastModifiedAt: doc.lastModifiedAt,
        createdAt: doc.createdAt,
        deleted: doc.deleted,
      }));

    if (!hasChanges) {
      callbacks?.onProgress?.(0, 0, 'Already up to date');
      callbacks?.onComplete?.(cachedGraphData);
      return {
        hasChanges: false,
        added: [],
        modified: [],
        deleted: [],
        graphData: cachedGraphData,
        documentMetadata,
      };
    }

    console.log('[Incremental] Changes detected:', {
      added: added.length,
      modified: modified.length,
      deleted: deleted.length,
    });

    // Start with cached data
    let nodesMap = new Map(cachedGraphData.nodes.map(n => [n.id, { ...n }]));
    let linksArray = [...cachedGraphData.links];

    // Remove deleted documents
    if (deleted.length > 0) {
      callbacks?.onProgress?.(0, deleted.length + added.length + modified.length, 'Removing deleted documents...');
      for (const docId of deleted) {
        nodesMap.delete(docId);
        linksArray = linksArray.filter(link => {
          const sourceId = typeof link.source === 'object' ? (link.source as any).id : link.source;
          const targetId = typeof link.target === 'object' ? (link.target as any).id : link.target;
          return sourceId !== docId && targetId !== docId;
        });
      }
    }

    // Remove stale tag→doc links for changed documents so they can be rebuilt
    if (includeTags) {
      const changedDocIds = new Set([...added, ...modified]);
      linksArray = linksArray.filter(link => {
        const src = typeof link.source === 'object' ? (link.source as any).id : link.source;
        const tgt = typeof link.target === 'object' ? (link.target as any).id : link.target;
        return !(src.startsWith('tag:') && changedDocIds.has(tgt));
      });
    }

    // Add new and update modified documents
    const docsToProcess = [...added, ...modified];
    if (docsToProcess.length > 0) {
      // First, try to get links via search for efficiency
      // when tags enabled, blocks are always fetched — links extracted from blocks directly
      const searchLinks = includeTags ? new Map<string, string[]>() : await this.discoverLinksViaSearch();
      const blockToDocMap = new Map<string, string>();

      // Initialize blockToDocMap with existing nodes
      for (const [nodeId, node] of nodesMap) {
        if (node.type === 'document') {
          blockToDocMap.set(nodeId, nodeId);
        }
      }

      let completed = 0;
      const totalWork = docsToProcess.length;

      for (const docId of docsToProcess) {
        if (signal?.aborted) {
          throw new Error('Operation aborted');
        }
        
        const doc = currentDocMap.get(docId);
        if (!doc || doc.deleted) continue;

        if (!signal?.aborted) {
          callbacks?.onProgress?.(completed + 1, totalWork, `Updating ${doc.title || 'Untitled'}...`);
        }

        // Remove old links from this document
        linksArray = linksArray.filter(link => {
          const sourceId = typeof link.source === 'object' ? (link.source as any).id : link.source;
          return sourceId !== docId;
        });

        // Add or update node
        const isNew = !nodesMap.has(docId);
        const node: GraphNode = {
          id: docId,
          title: doc.title || 'Untitled',
          type: 'document',
          linkCount: 0,
          clickableLink: doc.clickableLink,
          createdAt: doc.createdAt,
          lastModifiedAt: doc.lastModifiedAt,
        };
        nodesMap.set(docId, node);

        if (isNew) {
          callbacks?.onNodesReady?.([node]);
        }

        // Get links from search results or fetch blocks
        let links = searchLinks.get(docId) || [];
        let fetchedBlocks: CraftBlock[] | null = null;

        if (includeTags || links.length === 0 || links.some(id => !nodesMap.has(id) && !blockToDocMap.has(id))) {
          // Need to fetch blocks to resolve links (or to extract tags)
          try {
            if (signal?.aborted) break;
            const blocks = await this.fetchBlocks(docId, maxDepth, signal);
            if (signal?.aborted) break;
            fetchedBlocks = blocks;

            const addBlocksToMap = (blocks: CraftBlock[]) => {
              for (const block of blocks) {
                blockToDocMap.set(block.id, docId);
                if (block.content) addBlocksToMap(block.content);
              }
            };
            addBlocksToMap(blocks);

            links = [];
            for (const block of blocks) {
              links.push(...extractLinksFromBlock(block));
            }
          } catch (error) {
            console.warn(`[Incremental] Failed to fetch blocks for ${docId}:`, error);
            throw new CraftGraphBuildError([{
              documentId: docId,
              documentTitle: doc.title || 'Untitled',
              error,
            }]);
          }
        }

        // Extract and rebuild tag connections
        if (includeTags && fetchedBlocks) {
          const tags = new Set<string>();
          for (const block of fetchedBlocks) {
            extractTagsFromBlock(block).forEach(t => tags.add(t));
          }
          // Sort by depth so parent tags are created before children,
          // ensuring hierarchy links can always find the parent node
          const sortedTags = [...tags].sort((a, b) => a.split('/').length - b.split('/').length);
          for (const tag of sortedTags) {
            const tagId = `tag:${tag}`;
            if (!nodesMap.has(tagId)) {
              nodesMap.set(tagId, {
                id: tagId,
                title: `#${tag}`,
                type: 'tag',
                linkCount: 0,
                color: '#34d399',
                nodeSize: 2,
                metadata: { tagPath: tag, isNestedTag: tag.includes('/') },
              });
              // Add parent→child hierarchy link for nested tags
              if (tag.includes('/')) {
                const parentPath = tag.split('/').slice(0, -1).join('/');
                const parentId = `tag:${parentPath}`;
                if (nodesMap.has(parentId)) {
                  linksArray.push({ source: parentId, target: tagId });
                }
              }
            }
            linksArray.push({ source: tagId, target: docId });
          }
        }

        // Add new links
        const newLinks: GraphLink[] = [];
        for (const targetId of links) {
          const targetDocId = blockToDocMap.get(targetId) || targetId;
          
          if (docId !== targetDocId && (nodesMap.has(targetDocId) || currentDocMap.has(targetDocId))) {
            // Ensure target node exists
            if (!nodesMap.has(targetDocId)) {
              const targetDoc = currentDocMap.get(targetDocId);
              if (targetDoc) {
                const targetNode: GraphNode = {
                  id: targetDocId,
                  title: targetDoc.title || 'Untitled',
                  type: 'document',
                  linkCount: 0,
                  clickableLink: targetDoc.clickableLink,
                  createdAt: targetDoc.createdAt,
                  lastModifiedAt: targetDoc.lastModifiedAt,
                };
                nodesMap.set(targetDocId, targetNode);
                callbacks?.onNodesReady?.([targetNode]);
              }
            }

            if (nodesMap.has(targetDocId)) {
              newLinks.push({ source: docId, target: targetDocId });
            }
          }
        }

        if (newLinks.length > 0) {
          linksArray.push(...newLinks);
          callbacks?.onLinksDiscovered?.(newLinks);
        }

        completed++;
      }
      
      if (signal?.aborted) {
        throw new Error('Operation aborted');
      }
    }

    if (signal?.aborted) {
      throw new Error('Operation aborted');
    }

    // Remove tag nodes that no longer appear as a link source (orphaned after tag rename/removal)
    // Also remove any links referencing those orphaned tags to keep the graph clean
    if (includeTags) {
      const tagSources = new Set<string>();
      for (const link of linksArray) {
        const src = typeof link.source === 'object' ? (link.source as any).id : link.source;
        if (src.startsWith('tag:')) tagSources.add(src);
      }
      const orphanedTags = new Set<string>();
      for (const [nodeId, node] of nodesMap) {
        if (node.type === 'tag' && !tagSources.has(nodeId)) {
          nodesMap.delete(nodeId);
          orphanedTags.add(nodeId);
        }
      }
      if (orphanedTags.size > 0) {
        linksArray = linksArray.filter(link => {
          const src = typeof link.source === 'object' ? (link.source as any).id : link.source;
          const tgt = typeof link.target === 'object' ? (link.target as any).id : link.target;
          return !orphanedTags.has(src) && !orphanedTags.has(tgt);
        });
      }
    }

    // Recalculate link counts
    const linkCounts = new Map<string, number>();
    for (const link of linksArray) {
      const sourceId = typeof link.source === 'object' ? (link.source as any).id : link.source;
      const targetId = typeof link.target === 'object' ? (link.target as any).id : link.target;
      linkCounts.set(sourceId, (linkCounts.get(sourceId) || 0) + 1);
      linkCounts.set(targetId, (linkCounts.get(targetId) || 0) + 1);
    }

    const nodesArray = Array.from(nodesMap.values()).map(node => ({
      ...node,
      linkCount: linkCounts.get(node.id) || 0,
      color: (node.type === 'tag' || node.type === 'folder')
        ? (node.color ?? calculateNodeColor(linkCounts.get(node.id) || 0))
        : calculateNodeColor(linkCounts.get(node.id) || 0),
    }));

    let finalGraphData: GraphData = {
      nodes: nodesArray,
      links: linksArray,
    };

    if (signal?.aborted) {
      throw new Error('Operation aborted');
    }

    finalGraphData = rebuildNodeRelationships(finalGraphData);

    if (!signal?.aborted) {
      callbacks?.onProgress?.(docsToProcess.length, docsToProcess.length, 'Update complete');
      callbacks?.onComplete?.(finalGraphData);
    }

    return {
      hasChanges: true,
      added,
      modified,
      deleted,
      graphData: finalGraphData,
      documentMetadata,
    };
  }
}

export function createFetcher(baseUrl: string, apiKey?: string): CraftGraphFetcher {
  return new CraftGraphFetcher({ baseUrl, apiKey });
}
