/**
 * Server side of Graft on 1ar.io: a Craft API proxy (the browser cannot call
 * Craft directly because of CORS) and note summaries.
 *
 * Credentials come from the request and are never stored. The target must be
 * a Craft API host, so the proxy cannot be used to reach anything else.
 */
import { getCraftResponseHeaders } from "./response-headers"

const CRAFT_HOST_SUFFIX = ".craft.do"

/** True for an https URL on craft.do or one of its subdomains. */
export function isAllowedCraftUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false
  const host = url.hostname.toLowerCase()
  return host === "craft.do" || host.endsWith(CRAFT_HOST_SUFFIX)
}

const json = (body: unknown, status: number, headers?: HeadersInit) =>
  Response.json(body, { status, headers })

/** Forward GET or PUT /api/graft/craft/<path> to the Craft API named in x-craft-url. */
export async function proxyCraftRequest(request: Request, path: string): Promise<Response> {
  const craftUrl = request.headers.get("x-craft-url")
  const craftKey = request.headers.get("x-craft-key")
  if (!craftUrl || !craftKey) {
    return json({ error: "Missing Craft API credentials" }, 401)
  }
  if (!isAllowedCraftUrl(craftUrl)) {
    return json({ error: "Only Craft API URLs (https://connect.craft.do/...) are allowed" }, 400)
  }

  const search = new URL(request.url).search
  const base = craftUrl.replace(/\/+$/, "")
  const target = `${base}/${path.replace(/^\/+/, "")}${search}`
  // The joined URL must still point at a Craft host.
  if (!isAllowedCraftUrl(target)) {
    return json({ error: "Invalid Craft API path" }, 400)
  }

  try {
    const response = await fetch(target, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${craftKey}`,
        "Content-Type": "application/json",
      },
      body: request.method === "PUT" ? await request.text() : undefined,
      redirect: "manual",
    })

    if (!response.ok) {
      const details = await response.text()
      return json(
        { error: `Craft API error: ${response.statusText || response.status}`, details },
        response.status,
        getCraftResponseHeaders(response)
      )
    }

    const data = await response.json()
    return json(data, response.status, getCraftResponseHeaders(response))
  } catch (error) {
    console.error("[graft] Craft API proxy error:", error)
    return json({ error: "Failed to fetch from Craft API" }, 502)
  }
}

/** Collect every markdown string from a Craft block tree. */
export function extractAllMarkdown(blocks: unknown): string {
  const parts: string[] = []
  const traverse = (block: Record<string, unknown>) => {
    if (typeof block.markdown === "string") parts.push(block.markdown)
    if (Array.isArray(block.content)) {
      for (const item of block.content) {
        if (item && typeof item === "object") traverse(item as Record<string, unknown>)
      }
    }
  }
  if (Array.isArray(blocks)) {
    for (const block of blocks) {
      if (block && typeof block === "object") traverse(block as Record<string, unknown>)
    }
  } else if (blocks && typeof blocks === "object") {
    traverse(blocks as Record<string, unknown>)
  }
  return parts.join("\n\n").trim()
}

export function buildSummaryPrompt(content: string): string {
  return `Analyze the following NOTE and provide a concise summary in 2-5 bullet points.
Focus on:
- Main topics and key ideas
- Important insights or decisions
- Action items or conclusions
- Start with the summary right away, no preambles.
- Keep the summary under 100 words.
- Use telegraph style.

Keep each bullet point clear and actionable. Use markdown formatting.

<NOTE>
${content}
</NOTE>

Summary:`
}

export type SummaryInput =
  | { ok: true; content: string }
  | { ok: false; response: Response }

/** Validate a summarize request and load the note text from Craft. */
export async function loadNoteForSummary(request: Request): Promise<SummaryInput> {
  let body: { nodeId?: unknown; nodeType?: unknown; craftUrl?: unknown; craftKey?: unknown }
  try {
    body = await request.json()
  } catch {
    return { ok: false, response: json({ error: "Invalid JSON body" }, 400) }
  }
  const { nodeId, nodeType, craftUrl, craftKey } = body
  if (typeof nodeId !== "string" || !nodeId || typeof craftUrl !== "string" || typeof craftKey !== "string" || !craftKey) {
    return { ok: false, response: json({ error: "Missing required fields: nodeId, craftUrl, or craftKey" }, 400) }
  }
  if (nodeType !== "document" && nodeType !== "block") {
    return { ok: false, response: json({ error: "Can only summarize documents and blocks (not tags or folders)" }, 422) }
  }
  if (!isAllowedCraftUrl(craftUrl)) {
    return { ok: false, response: json({ error: "Only Craft API URLs (https://connect.craft.do/...) are allowed" }, 400) }
  }

  const blocksUrl = `${craftUrl.replace(/\/+$/, "")}/blocks?id=${encodeURIComponent(nodeId)}&maxDepth=-1`
  let blocks: unknown
  try {
    const response = await fetch(blocksUrl, {
      headers: { Authorization: `Bearer ${craftKey}`, "Content-Type": "application/json" },
      redirect: "manual",
    })
    if (!response.ok) {
      return {
        ok: false,
        response: json({ error: "Failed to fetch note content from Craft API", details: await response.text() }, response.status),
      }
    }
    blocks = await response.json()
  } catch (error) {
    console.error("[graft] Craft fetch for summary failed:", error)
    return { ok: false, response: json({ error: "Failed to fetch note content from Craft API" }, 502) }
  }

  const content = extractAllMarkdown(blocks)
  if (content.length < 10) {
    return { ok: false, response: json({ error: "Note has insufficient content to summarize" }, 422) }
  }
  if (content.length > 50000) {
    return { ok: false, response: json({ error: "Note is too large to summarize (max 50,000 characters)" }, 413) }
  }
  return { ok: true, content }
}
