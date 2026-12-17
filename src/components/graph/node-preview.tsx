
import * as React from "react"
import { track } from "@graft/lib/analytics"
import { IconX, IconExternalLink, IconChevronDown, IconChevronUp, IconLoader, IconAlertCircle, IconPencil } from "@tabler/icons-react"
import { Button } from "@graft/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@graft/components/ui/card"
import { Badge } from "@graft/components/ui/badge"
import { Skeleton } from "@graft/components/ui/skeleton"
import { SumrIcon } from "@graft/components/ui/sumr-icon"
import { getDemoSummary } from "@graft/lib/demo-summaries"
import type { GraphNode, GraphData } from "@graft/lib/graph"
import ReactMarkdown from 'react-markdown'

interface NodePreviewProps {
  node: GraphNode | null
  graphData: GraphData | null
  onClose: () => void
  onNodeSelect?: (nodeId: string) => void
  onTagRename?: (node: GraphNode) => void
}

function getSpaceId(): string | null {
  // Try to get spaceId from localStorage
  const storedSpaceId = localStorage.getItem("craft_space_id")
  if (storedSpaceId) return storedSpaceId
  
  // Try to extract from API URL if it contains spaceId
  const apiUrl = localStorage.getItem("graft_craft_api_url") || ""
  if (apiUrl) {
    // Check if spaceId is in the URL path (e.g., /spaces/{spaceId}/...)
    const spaceIdMatch = apiUrl.match(/\/spaces\/([a-f0-9-]+)/i)
    if (spaceIdMatch) return spaceIdMatch[1]
    
    // Check if spaceId is a query parameter
    try {
      const url = new URL(apiUrl)
      const spaceIdParam = url.searchParams.get("spaceId")
      if (spaceIdParam) return spaceIdParam
    } catch {
      // Invalid URL, ignore
    }
  }
  
  return null
}

export function NodePreview({ node, graphData, onClose, onNodeSelect, onTagRename }: NodePreviewProps) {
  const [isMinimized, setIsMinimized] = React.useState(false)
  const [summary, setSummary] = React.useState<string | null>(null)
  const [isSummarizing, setIsSummarizing] = React.useState(false)
  const [summaryError, setSummaryError] = React.useState<string | null>(null)
  const [isDemoSummary, setIsDemoSummary] = React.useState(false)
  // Bumped on every node change so a demo summary still typing stops writing.
  const summaryRun = React.useRef(0)
  const [linksToOpen, setLinksToOpen] = React.useState(true)
  const [linkedFromOpen, setLinkedFromOpen] = React.useState(true)

  // Reset summary when node changes
  React.useEffect(() => {
    summaryRun.current += 1
    setSummary(null)
    setSummaryError(null)
    setIsDemoSummary(false)
  }, [node?.id])

  if (!node) return null

  // Use clickableLink from node if available, otherwise construct it
  let craftUrl: string;
  if (node.clickableLink) {
    // Use the API-provided clickableLink directly
    craftUrl = node.clickableLink;
  } else {
    // Fallback: construct the URL with blockId and spaceId
    const spaceId = getSpaceId();
    craftUrl = spaceId 
      ? `craftdocs://open?blockId=${node.id}&spaceId=${spaceId}`
      : `craftdocs://open?blockId=${node.id}`;
  }
  
  const getNodeTitle = (nodeId: string): string => {
    const foundNode = graphData?.nodes.find(n => n.id === nodeId)
    return foundNode?.title || nodeId
  }

  const getNodeType = (nodeId: string): string | undefined => {
    return graphData?.nodes.find(n => n.id === nodeId)?.type
  }

  const handleSummarize = async () => {
    if (node.type === 'tag' || node.type === 'folder') return

    setIsSummarizing(true)
    setSummaryError(null)
    setSummary('') // Show empty summary container immediately
    setIsDemoSummary(false)

    try {
      const craftUrl = localStorage.getItem('graft_craft_api_url')
      const craftKey = localStorage.getItem('graft_craft_api_key')

      if (!craftUrl || !craftKey) {
        // Demo space: show a prewritten summary, typed out like a real one.
        const text = getDemoSummary(node, graphData)
        if (!text) throw new Error('Sumr summarizes notes. Pick a note to try it.')
        const run = summaryRun.current
        const words = text.split(/(\s+)/)
        setIsDemoSummary(true)
        await new Promise((r) => setTimeout(r, 700))
        for (let i = 0; i < words.length && run === summaryRun.current; i += 6) {
          setSummary(words.slice(0, i + 6).join(''))
          await new Promise((r) => setTimeout(r, 30))
        }
        track('Summarize Demo Note')
        return
      }

      console.log('Summarizing node:', {
        nodeId: node.id,
        nodeType: node.type,
        hasUrl: !!craftUrl,
        hasKey: !!craftKey,
      })

      const response = await fetch('/api/graft/summarize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId: node.id,
          nodeType: node.type,
          craftUrl,
          craftKey,
        }),
      })

      if (!response.ok) {
        const error = (await response.json()) as { error?: string }
        throw new Error(error.error || 'Summarization failed')
      }

      // Handle streaming response
      const reader = response.body?.getReader()
      const decoder = new TextDecoder()

      if (!reader) {
        throw new Error('No response body')
      }

      let accumulatedText = ''

      while (true) {
        const { done, value } = await reader.read()

        if (done) break

        const chunk = decoder.decode(value, { stream: true })
        accumulatedText += chunk
        setSummary(accumulatedText)

        // Mark as not loading after first chunk
        if (isSummarizing) {
          setIsSummarizing(false)
        }
      }

      track('Summarize Note', { nodeType: node.type })
    } catch (error) {
      setSummaryError(error instanceof Error ? error.message : String(error))
      setSummary(null)
    } finally {
      setIsSummarizing(false)
    }
  }

  // Minimized pill view
  if (isMinimized) {
    return (
      <div className="fixed bottom-4 left-4 right-4 z-50 md:left-auto md:right-4 md:w-96">
        <Card 
          className="cursor-pointer p-3 transition-transform hover:scale-[1.02]"
          onClick={() => setIsMinimized(false)}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium">{node.title}</span>
            <IconChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
          </div>
        </Card>
      </div>
    )
  }

  // Expanded view
  return (
    <div className="fixed left-4 right-4 top-[var(--header-offset)] z-50 md:left-auto md:right-4 md:w-96">
      <Card className="flex max-h-[calc(100dvh-var(--header-offset)-1rem)] flex-col">
        <CardHeader className="shrink-0 border-b">
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1">
              <CardTitle className="text-lg">{node.title}</CardTitle>
              <CardDescription className="mt-1">
                <Badge variant="secondary" className="mr-2">
                  {node.type}
                </Badge>
                {node.linkCount} {node.linkCount === 1 ? "connection" : "connections"}
              </CardDescription>
            </div>
            <div className="flex shrink-0 flex-col gap-1">
              <Button
                variant="ghost"
                size="icon"
                onClick={onClose}
                className="shrink-0"
                title="Close"
              >
                <IconX className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setIsMinimized(true)}
                className="shrink-0"
                title="Minimize"
              >
                <IconChevronDown className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="mt-4 flex gap-2">
            {node.type !== 'tag' && (
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => {
                  track("Open in Craft")
                  window.open(craftUrl, "_blank")
                }}
              >
                <IconExternalLink className="mr-2 h-4 w-4" />
                Open in Craft
              </Button>
            )}
            {node.type === 'tag' ? (
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => {
                  track("Tag Rename Open")
                  onTagRename?.(node)
                }}
                disabled={!onTagRename}
              >
                <IconPencil className="mr-2 h-4 w-4" />
                Rename Tag
              </Button>
            ) : (
              <Button
                variant="secondary"
                className="flex-1"
                onClick={handleSummarize}
                disabled={node.type === 'folder' || isSummarizing}
              >
                {isSummarizing ? (
                  <>
                    <IconLoader className="mr-2 h-4 w-4 animate-spin" />
                    Summarizing...
                  </>
                ) : (
                  <>
                    <SumrIcon className="mr-2 h-4 w-4" />
                    Sumr
                  </>
                )}
              </Button>
            )}
          </div>
          {summary !== null && (
            <div className="mt-4 rounded-lg border bg-muted/50 p-3">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h4 className="text-sm font-medium py-2">Sumr summary</h4>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    setSummary(null)
                    setSummaryError(null)
                  }}
                  title="Close summary"
                >
                  <IconX className="h-3 w-3" />
                </Button>
              </div>
              {isSummarizing && summary === '' ? (
                <div className="space-y-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              ) : (
                <div className="prose prose-sm dark:prose-invert max-w-none">
                  <ReactMarkdown>{summary}</ReactMarkdown>
                </div>
              )}
              {!isSummarizing && summary && (
                <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">
                  {isDemoSummary
                    ? "Sample summary from the demo space. Connect Craft to summarize your own notes."
                    : "Summarized by Sumr."}{" "}
                  <a
                    href="/sumr/?utm_source=graft&utm_medium=summary"
                    target="_blank"
                    rel="noopener"
                    onClick={() => track("Sumr Link Click")}
                    className="underline decoration-dotted underline-offset-2 hover:text-foreground transition-colors"
                  >
                    Get Sumr for iPhone and Mac
                  </a>
                </p>
              )}
            </div>
          )}
          {summaryError && (
            <div className="mt-4 rounded-lg border border-destructive/50 bg-destructive/10 p-3">
              <div className="flex items-start gap-2">
                <IconAlertCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="text-sm text-destructive">{summaryError}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleSummarize}
                    className="mt-2"
                  >
                    Try Again
                  </Button>
                </div>
              </div>
            </div>
          )}
        </CardHeader>
        <CardContent className="node-preview-content flex-1 overflow-y-auto px-6">
          <div className="space-y-4">
            {node.type !== 'tag' && node.type !== 'folder' && (
              <div>
                <h3 className="mb-2 text-sm font-medium">Document ID</h3>
                <code className="rounded bg-muted px-2 py-1 text-xs break-all">{node.id}</code>
              </div>
            )}
            
            {/* Tags section — document node: tags this doc belongs to */}
            {node.type !== 'tag' && (() => {
              const docTags = (node.linkedFrom || []).filter(id => getNodeType(id) === 'tag')
              if (docTags.length === 0) return null
              return (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Tags ({docTags.length})</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {docTags.map((tagId) => (
                      <button
                        key={tagId}
                        onClick={() => onNodeSelect?.(tagId)}
                        className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 transition-colors hover:bg-emerald-500/25"
                      >
                        {getNodeTitle(tagId)}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })()}

            {/* Tags (parent) — tag node: the parent tag if this is a nested tag */}
            {node.type === 'tag' && (() => {
              const parentTags = (node.linkedFrom || []).filter(id => getNodeType(id) === 'tag')
              if (parentTags.length === 0) return null
              return (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Tags (parent)</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {parentTags.map((tagId) => (
                      <button
                        key={tagId}
                        onClick={() => onNodeSelect?.(tagId)}
                        className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 transition-colors hover:bg-emerald-500/25"
                      >
                        {getNodeTitle(tagId)}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })()}

            {/* Tags (children) — tag node: nested subtags of this tag */}
            {node.type === 'tag' && (() => {
              const childTags = (node.linksTo || []).filter(id => getNodeType(id) === 'tag')
              if (childTags.length === 0) return null
              return (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Tags (children)</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {childTags.map((tagId) => (
                      <button
                        key={tagId}
                        onClick={() => onNodeSelect?.(tagId)}
                        className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 transition-colors hover:bg-emerald-500/25"
                      >
                        {getNodeTitle(tagId)}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })()}

            {(() => {
              const docLinks = (node.linksTo || []).filter(id => getNodeType(id) !== 'tag')
              if (docLinks.length === 0) return null
              return (
                <div>
                  <button
                    className="mb-2 flex w-full items-center justify-between text-sm font-medium"
                    onClick={() => setLinksToOpen(o => !o)}
                  >
                    <span>Links to ({docLinks.length})</span>
                    {linksToOpen ? <IconChevronUp className="h-3.5 w-3.5 text-muted-foreground" /> : <IconChevronDown className="h-3.5 w-3.5 text-muted-foreground" />}
                  </button>
                  {linksToOpen && (
                    <div className="space-y-2">
                      {docLinks.map((linkId) => (
                        <div
                          key={linkId}
                          onClick={() => onNodeSelect?.(linkId)}
                          className="cursor-pointer rounded bg-muted p-2 transition-colors hover:bg-muted/80"
                        >
                          <div className="text-sm font-medium">{getNodeTitle(linkId)}</div>
                          <code className="text-xs text-muted-foreground break-all">{linkId}</code>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })()}

            {(() => {
              const docLinks = (node.linkedFrom || []).filter(id => getNodeType(id) !== 'tag')
              if (docLinks.length === 0) return null
              return (
                <div>
                  <button
                    className="mb-2 flex w-full items-center justify-between text-sm font-medium"
                    onClick={() => setLinkedFromOpen(o => !o)}
                  >
                    <span>Linked from ({docLinks.length})</span>
                    {linkedFromOpen ? <IconChevronUp className="h-3.5 w-3.5 text-muted-foreground" /> : <IconChevronDown className="h-3.5 w-3.5 text-muted-foreground" />}
                  </button>
                  {linkedFromOpen && (
                    <div className="space-y-2">
                      {docLinks.map((linkId) => (
                        <div
                          key={linkId}
                          onClick={() => onNodeSelect?.(linkId)}
                          className="cursor-pointer rounded bg-muted p-2 transition-colors hover:bg-muted/80"
                        >
                          <div className="text-sm font-medium">{getNodeTitle(linkId)}</div>
                          <code className="text-xs text-muted-foreground break-all">{linkId}</code>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })()}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

