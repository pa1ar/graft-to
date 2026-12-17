# CLAUDE.md

Project rules: [AGENTS.md](AGENTS.md).

## Overview

Graft: interactive 2D and 3D force-directed graph of a Craft space (links, tags, folders). The browser builds the graph; the Worker only proxies Craft requests (CORS) and makes note summaries.

## Commands

```bash
bun run dev:api    # wrangler dev, API on :8787
bun run dev        # Vite dev page (index.html stands in for the 1ar.io page)
bun run test       # bun tests in tests/
bun run typecheck
bun run build      # vite build + scripts/postbuild.mjs (CSS scoping, _headers)
bun run deploy     # check + wrangler deploy
```

## Stack

- React 19, Vite 6, Tailwind CSS 4.3 (pinned to the 1ar.io site's version), shadcn/ui on Radix
- react-force-graph-2d and react-force-graph-3d, three.js loaded only for 3D
- Cloudflare Worker with static assets, rate limiting binding, `ai` SDK with OpenRouter
- IndexedDB cache (no TTL), localStorage for credentials and settings

## Code map

- `src/main.tsx`: entry, mounts `App` on `#graft-root`
- `src/components/App.tsx`: app shell, settings, layout
- `src/lib/graph/`: framework-free graph library. See [`src/lib/graph/CLAUDE.md`](src/lib/graph/CLAUDE.md)
- `src/components/graph/`: 2D and 3D rendering. See [`src/components/graph/CLAUDE.md`](src/components/graph/CLAUDE.md)
- `src/api/craft.ts`: Craft proxy (https Craft hosts only) and summary input
- `src/worker/index.ts`: routes `/api/graft/craft/*` and `/api/graft/summarize`, origin check, rate limit, `x-served-by` header
- `scripts/scope-css.mjs`: puts graft.css in the `graft` layer and scopes it to `.graft-app` and `[data-slot]` portals

## Notes

- Browser-only code (`localStorage`, IndexedDB, `window`) needs guards where it might run in tests.
- Import paths use `@graft/*` (tsconfig and Vite alias).
- The import alias and file layout come from the 1ar.io copy (17 Dec 2026), which replaced the Next.js app of 0.6.3.

## Craft API

Reference: the Craft API docs in the `craft-do-api` reference project (OpenAPI spec included).

- Links come from markdown via the `block://` regex and map from block IDs to document IDs
- Tags come from the hashtag regex with nested paths (`#a/b/c`)
- Folders come from `/folders`, star topology
