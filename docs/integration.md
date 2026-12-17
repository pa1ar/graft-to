# Page contract with 1ar.io

Graft's page lives in the 1ar.io site (private repo), at `src/pages/tools/graft/app.astro`. That page and this repo agree on the following. Change both sides together.

## The page provides

- `<div id="graft-root"></div>` inside the site layout (full width, no footer). `src/main.tsx` mounts the app there. The app renders its own `.graft-app` container.
- `<link rel="stylesheet" href="/tools/graft/app/_app/graft.css">` and `<script type="module" src="/tools/graft/app/_app/graft.js">`.
- Preflight, fonts, `prose` styles and `--header-height` from the site stylesheet. The site header is fixed; Graft panels start below it (`--header-offset`).
- The `dark` class on `<html>` for the site theme. The `--graft-*` colors follow it. Tailwind `dark:` variants in Graft follow the OS setting, as before the split (backlog: [dark-variant](./backlog/dark-variant.md)).
- `@layer theme, base, components, utilities, graft;` at the top of the site stylesheet, so the `graft` layer ranks last however the link is placed.
- `/api/t` for usage events (`src/lib/analytics.ts` sends `{ n, p, d }`).

## This repo provides

- `graft.js` and `graft.css` under stable names, revalidated on every load (ETag). Chunks and assets carry hashes and are cached for a year.
- `/api/graft/craft/*` and `/api/graft/summarize`, with the same request and response shapes as before the split.
- Every answer from the Worker carries `x-served-by: graft`.

## Routing

The 1ar.io Worker has the route `1ar.io/*`. This Worker has `1ar.io/tools/graft/app/_app/*` and `1ar.io/api/graft/*` (and the same on `next.1ar.io`, the staging site). Cloudflare sends a request to the most specific matching route ([docs](https://developers.cloudflare.com/workers/configuration/routing/routes/)).

## Storage

The origin is `https://1ar.io` for both Workers, so saved connections (`graft_craft_api_url`, `graft_craft_api_key`), settings (`graft_*`) and the IndexedDB graph cache are shared with every earlier 1ar.io version of the app.
