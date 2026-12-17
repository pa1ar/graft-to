# Graft

**Graph visualization for Craft documents**

Graft draws your Craft space as an interactive 2D or 3D graph of documents, links, tags and folders, so you can see how your notes relate to each other.

[![Try Graft](https://img.shields.io/badge/Try-Graft-fcc800?style=for-the-badge&labelColor=1a1a1a)](https://1ar.io/tools/graft/app/) [![Read on 1ar.io](https://img.shields.io/badge/Read_on-1ar.io-fcc800?style=for-the-badge&labelColor=1a1a1a)](https://1ar.io/tools/graft/) [![Sponsor](https://img.shields.io/badge/Sponsor-1ar.io-fcc800?style=for-the-badge&labelColor=1a1a1a)](https://1ar.io/tools/graft/)

![Graft 2D graph](./docs/images/graft-to-2d.png)
*Interactive 2D force-directed graph of document connections*

Graft runs at [1ar.io/tools/graft/app/](https://1ar.io/tools/graft/app/). This repository holds its full source and deploys it. graft.to redirects to the app.

## Features

- **Interactive graph**: a force-directed layout of document relationships
- **Local graph data**: the graph is built and cached in your browser (IndexedDB)
- **Incremental refresh**: only documents changed since the last sync are fetched again
- **Node preview**: click a node to see its connections and open it in Craft
- **Summaries**: a short AI summary of a note, on request
- **Tag rename**: rename a tag across the whole space (asks first, writes through the Craft API)
- **Graph statistics**: connection counts, orphan nodes and the most connected documents
- **3D view**: orbit controls, labels and a bloom mode

![Graft 3D graph](./docs/images/graft-to-3d.png)
*3D graph view*

## Getting started

You need:

- A Craft account
- A Craft API URL and key (from Craft Imagine)

![Where to find the Craft API URL and key in Imagine](./docs/images/craft-imagine.png)
*Where to find the Craft API URL and key in Imagine*

## How it works

1. **Connect**: enter your Craft API URL and key. Graft saves them in your browser's `localStorage`.
2. **Fetch**: Graft loads your documents through the Craft API proxy (see below).
3. **Extract**: it reads links, tags and folders from the documents.
4. **Build and draw**: it turns them into nodes and edges and renders the graph.
5. **Refresh**: it compares `lastModifiedAt` timestamps and fetches only what changed.
6. **Disconnect**: removes the credentials from `localStorage` and clears the cached graph.
7. **Clear cache**: rebuilds the graph from scratch, for example after a sync problem.

![Connecting Graft to Craft](./docs/images/graft-how-to-connect.png)
*Paste your Craft API credentials and click "Save connection"*

## Privacy

What passes through a server, and what stays:

- **Craft requests go through a proxy.** Browsers cannot call the Craft API from another site (CORS), so each request goes to `1ar.io/api/graft/craft/...` with your API URL and key in request headers. The proxy, a Cloudflare Worker, forwards it to Craft and returns the answer. It accepts only `https` Craft hosts (`craft.do` and its subdomains). It does not store or log your credentials or note content.
- **Summaries go to OpenRouter.** When you ask for a summary, the Worker loads that note from Craft and sends its text to a language model through [OpenRouter](https://openrouter.ai/) (currently `google/gemini-2.5-flash-lite`). The summary streams back to you. Graft stores neither the note nor the summary. OpenRouter and the model provider handle the text under their own terms.
- **Your browser keeps the rest.** Credentials stay in `localStorage`, the graph cache in IndexedDB. Nothing about your space is stored on a server.
- **Usage counts.** Graft sends a few named events (for example "Connection Success", "Open in Craft", "Summarize Note") to the 1ar.io site log, plus page views. They carry no document names, tags, IDs or API details. Browsers that send Global Privacy Control are not counted. The 1ar.io page also loads Cloudflare Web Analytics.

Please review the code and open an issue if something here is wrong.

## Architecture

```
browser
  1ar.io/tools/graft/app/          page from the 1ar.io site: header, theme, <div id="graft-root">
  1ar.io/tools/graft/app/_app/*    this repo: graft.js, graft.css, chunks, demo graph (static assets)
  1ar.io/api/graft/craft/*         this repo: Craft API proxy (GET, PUT)
  1ar.io/api/graft/summarize       this repo: note summaries (POST, rate limited)
```

- **App**: React 19, react-force-graph-2d and react-force-graph-3d (three.js loads only for the 3D view), shadcn/ui on Radix, Tailwind CSS 4. Built with Vite.
- **Worker**: one Cloudflare Worker (`src/worker/index.ts`) on two route patterns. Static assets answer `_app/*`; the Worker code answers `/api/graft/*`.
- **Styles**: the page already has the site's Tailwind build. `scripts/scope-css.mjs` puts Graft's sheet in its own cascade layer and scopes it to Graft elements, so neither stylesheet changes the other. The page contract is in [docs/integration.md](./docs/integration.md).

### Graph library

The graph logic in `src/lib/graph/` has no UI or framework code:

```typescript
import { createFetcher } from "@graft/lib/graph"

const fetcher = createFetcher(apiUrl, apiKey)
const graph = await fetcher.buildGraph({
  onProgress: (current, total, message) => console.log(`${current}/${total}: ${message}`),
})
```

### Project structure

```
src/
├── main.tsx            bundle entry, mounts on #graft-root
├── components/
│   ├── App.tsx         the app
│   ├── graph/          2D and 3D graph, controls, node preview, tag rename
│   └── ui/             shadcn/ui components
├── hooks/              use-craft-graph
├── lib/graph/          graph library: types, parser, fetcher, cache, tag rename
├── api/                Craft proxy and summary input (used by the Worker)
├── worker/index.ts     the Cloudflare Worker
└── styles/             graft.css (Tailwind entry), app.css, graft-tailwind.css
tests/                  bun tests
scripts/                post-build CSS scoping, demo graph builder
index.html, dev/        local dev page that stands in for the 1ar.io page
```

## Development

Requires [Bun](https://bun.sh).

```bash
bun install
bun run dev:api   # Worker with the API on http://localhost:8787 (wrangler dev)
bun run dev       # app on http://localhost:5173/tools/graft/app/_app/
```

For summaries in local dev, put `OPENROUTER_API_KEY=...` in `.dev.vars` (ignored by git).

```bash
bun run test        # unit tests
bun run typecheck
bun run build       # dist/ for the Worker
```

Demo graph: `API_URL='...' API_KEY='...' bun scripts/build-demo-graph.ts` writes `public/demo-graph.json`.

## License

MIT

## Background

I built Graft as an experiment for Craft's [winter hackathon challenge](https://documents.craft.me/Zjbc632wOHlzX6). Ideas for later:

- A similarity graph that links documents without explicit links
- Link suggestions based on semantic similarity
- Summaries of recent changes in your space
- Themes (inspiration images in [my Craft document](https://1ar.craft.me/graft))
- More visualization options
- AR: your graph in AR glasses
