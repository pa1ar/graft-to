# Graft in its own repo and Worker

Goal: Graft lives in this public repo again and deploys as its own Cloudflare Worker. Users keep the same URL (`https://1ar.io/tools/graft/app/`), the same 1ar.io header and theme, and their saved Craft connections. The 1ar.io site (private repo) stops installing and building Graft.

Out of scope: Autaxy (also vendored in 1ar.io `packages/`, follow-up there), the landing page copy, the graft.to redirect.

## Facts checked (17 Dec 2026)

- The current source is in 1ar.io `packages/graft` (from 1ar.io #91, last fix #120 at `eb4e8e1`). This repo still holds the stale Next.js 0.6.3 copy.
- The app page `/tools/graft/app/` renders inside the 1ar.io `BaseLayout` (site header, theme, fonts, preflight). Graft's Tailwind classes are compiled by the site's single Tailwind build (`graft-tailwind.css` in `global.css`, about 7 KB gzipped on every page).
- Earlier lesson (1ar.io plan `2026-12-13-graft-on-1ar`): a second Tailwind sheet in the same `utilities` layer let site base classes beat Graft's responsive variants.
- Cloudflare routes: "When more than one route pattern could match a request URL, the most specific route pattern wins" ([routes docs](https://developers.cloudflare.com/workers/configuration/routing/routes/)). Routes also take precedence over a Custom Domain on the same hostname (same page). Per docs, untested here until step 3.
- Workers static assets match by full pathname and send `Cache-Control: public, max-age=0, must-revalidate` with an ETag; `_headers` sets other headers ([headers docs](https://developers.cloudflare.com/workers/static-assets/headers/)). Per docs.
- Rate limiting binding: `ratelimits` in wrangler config, period 10 or 60 seconds, approximate and per location ([docs](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)). Per docs.

## Options

| Option | 1ar.io installs and builds Graft | What users see | Verdict |
| --- | --- | --- | --- |
| Git submodule | yes | same | no: pointer bumps, same build cost |
| npm package from this repo | yes | same | fallback only: publish and bump on every change |
| Graft Worker serves the whole app page | no | loses the 1ar.io header or needs a copy of it | no: visible change or header drift |
| Graft Worker serves the bundle and API, 1ar.io keeps a thin shell page | no | same | chosen |

## Shape

```
browser
  1ar.io/tools/graft/              -> Worker 1ar-io   landing page and FAQ (unchanged)
  1ar.io/tools/graft/app/          -> Worker 1ar-io   shell: BaseLayout + #graft-root + graft.css + graft.js
  1ar.io/tools/graft/app/_app/*    -> Worker graft    static assets: graft.js, graft.css, hashed chunks, demo-graph.json
  1ar.io/api/graft/*               -> Worker graft    Craft proxy, summaries (OpenRouter), rate limit
```

Contract between the repos, written down in both:

- The shell renders `<div id="graft-root" class="graft-app">` inside `BaseLayout fullWidth hideFooter`, loads `/tools/graft/app/_app/graft.css` and the module `/tools/graft/app/_app/graft.js`.
- The site provides preflight, fonts, `--header-height` and the `html.dark` class. Graft follows them.
- Graft sends events to `/api/t` with the site's event shape (name, path, properties) and respects Global Privacy Control.
- Entry files keep stable names and revalidate (default asset caching). Hashed chunks get `immutable` through `_headers`.

CSS isolation: Graft's sheet has no preflight, sits in its own cascade layer `graft` (declared after the site's layers, so it wins over site utilities), and every selector is scoped to `.graft-app` and Radix portals (`[data-slot]`, which no site component uses). Theme variables land on `.graft-app, [data-slot]` instead of `:root`, so the site header keeps its own tokens. The site uses the default Tailwind theme, so the values match today.

## Tasks

- [x] 1. Plan, Fable second opinion, fold in findings (see Review)
- [x] 2. Import the 1ar.io copy (`packages/graft/src`, `tests/graft`, `public/tools/graft/demo-graph.json`, `graft.css`, `graft-tailwind.css`) at 1ar.io `main`, which includes #120. Replace the Next.js app. One import commit naming the source commit; private history stays out (its messages and other paths are private)
- [x] 3. Build: Vite library-style build to `dist/tools/graft/app/_app/` (`graft.js` entry mounting on `#graft-root`, `graft.css`, hashed chunks, three.js still lazy), Tailwind 4 with the layer and scope step, `_headers`
- [x] 4. Worker: `src/worker.ts` with `/api/graft/craft/*` (GET, PUT) and `/api/graft/summarize` (POST), `ai` SDK and OpenRouter, rate limit binding keyed by `cf-connecting-ip`, `OPENROUTER_API_KEY` as a Worker secret. Routes on `1ar.io` and `next.1ar.io` (staging shell) for both patterns
- [x] 5. Local dev page (`index.html` with a stand-in header) and `bun run dev` through the Cloudflare Vite plugin
- [x] 6. Tests (`bun test`), typecheck, build pass. CI workflow on PRs
- [x] 7. Deploy: `bun run deploy` from a maintainer machine, documented in AGENTS.md. No deploy token in this public repo (see Review)
- [x] 8. README: correct privacy wording (requests pass through the 1ar.io proxy, summaries go to OpenRouter, nothing stored), no links to the private repo, no emoji. CLAUDE.md and AGENTS.md describe the new stack
- [x] 9. Set `OPENROUTER_API_KEY` on the Worker before its routes go live, then deploy the Graft Worker. Check `/tools/graft/app/_app/graft.js` and both API routes on production while the old shell still runs (API behavior is identical, so the takeover is invisible). Responses carry `x-served-by: graft`, which proves the route took over
- [x] 10. 1ar.io PR: shell page, remove `packages/graft`, `src/pages/api/graft`, `graft*.css` and its `global.css` import, `tests/graft`, `test:graft`, `@graft/*` alias, `graftSummarizeIpLimiter`, Graft-only deps (each checked against Autaxy and the site). Keep the landing page and FAQ. `@layer theme, base, components, utilities, graft;` at the top of `global.css`, so the layer order does not depend on where the link sits. `tests/sitemap.test.ts` and `tsconfig.json` cleanup. Contract note in its docs. Build, check:layout, bundle secrets, merge, deploy run green
- [x] 11. Production e2e: app loads (2D, 3D, light and dark, 390 px and desktop), computed styles of Graft elements match the old page, Craft connection with the read-only test connection, summary streams, saved connection and settings survive a reload, landing page and FAQ work, `next.1ar.io` shell loads
- [x] 12. Wrap up: PRs merged, worktrees and branches removed, plan to `completed/`, Autaxy follow-up filed in 1ar.io `docs/backlog/`, 1ar.io OP decision. URLs do not change, so no AI search re-sync

## Rollback

1. `npx wrangler rollback <version>` the `1ar-io` Worker to the version before the shell (it still has the API routes and the bundled app), and open a revert PR in 1ar.io at once, or the next push to `main` redeploys the shell.
2. Delete the Graft Worker routes through the API (`GET /zones/<zone>/workers/routes`, then `DELETE` each Graft route). Confirm with `curl -sI https://1ar.io/api/graft/summarize` that `x-served-by: graft` is gone.

## Review (Fable, 17 Dec 2026) and what changed

- A Cloudflare deploy token cannot be narrowed to one Worker, so a token in a public repo could redeploy `1ar-io`. Deploys stay manual; CI only tests and builds.
- `dark:` follows the OS today (no `@custom-variant dark` in the site build), while the `--graft-*` colors follow `html.dark`. The split keeps that behavior exactly; the mismatch goes to `docs/backlog/`.
- Layer mechanics: `@property` hoisted, `@keyframes` unscoped, `properties` layer scoped, unlayered Graft rules stay above Graft utilities inside `graft`, Tailwind pinned to the site's 4.3.5, site declares the `graft` layer.
- Stale lazy chunks after a deploy: a failed dynamic import reloads the page once.
- Combobox positioner has no `data-slot`; nothing imports the combobox today. Latent, noted in the backlog.
- Rollback completed (revert PR, route deletion by API, marker header).
- Verified fine by the review: no 404 window, `src/worker.ts` never sees the split paths, `normalize-links` skips files, no CSP, cross-site POSTs are preflighted and the Worker sends no CORS headers.

## Evidence (17 Dec 2026)

- graft-to #6 merged, Worker `graft` version `44ecc96d` deployed by hand; 1ar.io #130 merged, Deploy run green. `1ar-io` rollback target before the shell: `b41f291c`.
- Production: `x-served-by: graft` on `_app/*` and `/api/graft/*` (route precedence tested, not only per docs); Craft proxy returned 3066 documents with the read-only test connection; other hosts 400; cross-site origin 403; summary streamed; chunks `immutable`.
- Browser (incognito, production): connection saved on the old bundle survived the switch to the new bundle; computed styles of 220 elements (site header and Graft, 33 properties each) identical before and after in dark desktop; light theme, 390 px and 3D (WebGL, lazy chunks) checked.
- graft.to still redirects; Vercel Git deployments off.
- URLs unchanged, so no AI search re-sync. `next.1ar.io` gets the shell with the next staging deploy; its Graft routes are in place.

## Calls

- Rate limit: 5 summaries per 60 seconds per IP and location (was 10 per 10 minutes in D1). The binding cannot do 10 minutes; summaries are cheap.
- No private history import.
- Staging (`next.1ar.io`) uses the production Graft Worker; Graft keeps no state.
