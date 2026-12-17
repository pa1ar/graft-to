# Graft

Graft draws a Craft space as a 2D or 3D graph. Public repo `pa1ar/graft-to`. It runs on 1ar.io as its own Cloudflare Worker. Read [CLAUDE.md](CLAUDE.md) for the code map and [docs/integration.md](docs/integration.md) for the contract with the 1ar.io page.

## Rules

- This repo is public. Keep private material out: no links to the private 1ar.io site repo, no internal paths, client names or secrets. The 1ar.io side is described by its public URLs.
- Plans go to `docs/plans/YYYY-MM-DD-name.md` with checkbox tasks, then `docs/plans/completed/`. Deferred work goes to `docs/backlog/`.
- Run `bun run check` (typecheck, tests, build) before a PR. UI changes also need a look at `https://1ar.io/tools/graft/app/` after deploy, at 390 px and desktop, light and dark.
- Changes to the page contract (entry names, mount id, API shapes, layer name) need a matching change in the 1ar.io page. Update `docs/integration.md`.
- No emoji in docs or UI copy.

## graft.to

graft.to is a Vercel project that 308s every path to the app. Its live deployment predates the Worker. `vercel.json` keeps the redirect rules and turns off Git deployments, so pushes here never replace it. The domain runs to Dec 2027.

## Deploy

Deploys are manual, from a maintainer machine with wrangler logged in to the 1ar labs Cloudflare account. A Cloudflare deploy token cannot be limited to this Worker, so none sits in this public repo.

```bash
bun run deploy            # check, then wrangler deploy (Worker "graft", routes in wrangler.jsonc)
npx wrangler versions list
npx wrangler rollback <version-id>
```

Secret: `OPENROUTER_API_KEY` (`npx wrangler secret put OPENROUTER_API_KEY`). After a deploy, check `curl -sI https://1ar.io/tools/graft/app/_app/graft.js` shows `x-served-by: graft` and the app loads.

A bad deploy: roll back this Worker first. Deleting its routes (Cloudflare API, zone `1ar.io`, `workers/routes`) breaks the app, because the 1ar.io Worker no longer serves Graft.
