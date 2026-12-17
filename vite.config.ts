import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { fileURLToPath } from "node:url"

// The bundle is served by the Graft Worker at /tools/graft/app/_app/ on 1ar.io.
// Entry names stay stable (graft.js, graft.css) because the 1ar.io shell page
// links them; chunks and assets carry hashes and are cached as immutable.
export const BASE = "/tools/graft/app/_app/"

export default defineConfig(({ command }) => ({
  base: BASE,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@graft": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // Local dev: index.html stands in for the 1ar.io shell, the API runs in
  // `wrangler dev` on port 8787.
  server: {
    proxy: { "/api/graft": "http://localhost:8787" },
  },
  build: {
    outDir: `dist${BASE}`,
    emptyOutDir: true,
    cssCodeSplit: false,
    sourcemap: true,
    rollupOptions: {
      input: command === "build" ? fileURLToPath(new URL("./src/main.tsx", import.meta.url)) : undefined,
      output: {
        entryFileNames: "graft.js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: (info) =>
          info.names?.some((n) => n.endsWith(".css")) ? "graft.css" : "assets/[name]-[hash][extname]",
      },
    },
  },
}))
