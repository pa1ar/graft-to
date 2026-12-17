/**
 * The Graft Worker. On 1ar.io it owns two routes (wrangler.jsonc):
 *   /tools/graft/app/_app/*  the app bundle, served from static assets before
 *                            this code runs
 *   /api/graft/*             the Craft API proxy and note summaries
 * Everything else on 1ar.io, including the page at /tools/graft/app/, belongs
 * to the 1ar.io Worker.
 */
import { streamText } from "ai"
import { createOpenRouter } from "@openrouter/ai-sdk-provider"
import { buildSummaryPrompt, loadNoteForSummary, proxyCraftRequest } from "../api/craft"

export interface Env {
  OPENROUTER_API_KEY?: string
  SUMMARIZE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> }
}

const CRAFT_PREFIX = "/api/graft/craft/"
const SUMMARIZE_PATH = "/api/graft/summarize"
const SUMMARY_MODEL = "google/gemini-2.5-flash-lite"

// Browsers send Origin on POST and PUT. Requests from other sites get no
// answer; scripts without an Origin header are still rate limited.
const ALLOWED_ORIGINS = new Set(["https://1ar.io", "https://next.1ar.io"])
const isAllowedOrigin = (origin: string | null) =>
  !origin || ALLOWED_ORIGINS.has(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin)

const json = (body: unknown, status: number, headers?: HeadersInit) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } })

export async function summarize(request: Request, env: Env): Promise<Response> {
  if (env.SUMMARIZE_LIMITER) {
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown"
    try {
      const { success } = await env.SUMMARIZE_LIMITER.limit({ key: `graft-summarize:${ip}` })
      if (!success) {
        return json({ error: "Rate limit exceeded. Try again in 60 seconds." }, 429, { "Retry-After": "60" })
      }
    } catch {
      // Limiter unavailable: answer anyway, as before on 1ar.io.
    }
  }

  const note = await loadNoteForSummary(request)
  if (!note.ok) return note.response

  if (!env.OPENROUTER_API_KEY) {
    console.error("[graft] OPENROUTER_API_KEY is not set")
    return json({ error: "AI service not configured." }, 503)
  }

  try {
    const openrouter = createOpenRouter({ apiKey: env.OPENROUTER_API_KEY })
    const result = streamText({
      model: openrouter.chat(SUMMARY_MODEL),
      prompt: buildSummaryPrompt(note.content),
    })
    return result.toTextStreamResponse({ headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[graft] summary failed:", error)
    return json({ error: "Failed to generate summary" }, 500)
  }
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url)

  if (!isAllowedOrigin(request.headers.get("origin"))) {
    return json({ error: "Forbidden" }, 403)
  }

  if (pathname.startsWith(CRAFT_PREFIX)) {
    if (request.method !== "GET" && request.method !== "PUT") {
      return json({ error: "Method not allowed" }, 405, { Allow: "GET, PUT" })
    }
    return proxyCraftRequest(request, pathname.slice(CRAFT_PREFIX.length))
  }

  if (pathname === SUMMARIZE_PATH) {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST" })
    return summarize(request, env)
  }

  return json({ error: "Not found" }, 404)
}

// Marks every API answer, so a check can tell this Worker from the 1ar.io one.
async function fetchHandler(request: Request, env: Env): Promise<Response> {
  const response = await handle(request, env)
  const marked = new Response(response.body, response)
  marked.headers.set("x-served-by", "graft")
  marked.headers.set("X-Content-Type-Options", "nosniff")
  return marked
}

export default { fetch: fetchHandler } satisfies ExportedHandler<Env>
