// After `vite build`: scope and layer graft.css (scope-css.mjs), then write
// dist/_headers, which Workers static assets read from the assets root.
import { readFile, writeFile } from "node:fs/promises"
import { scopeCss } from "./scope-css.mjs"

const dir = "dist/tools/graft/app/_app"
const cssPath = `${dir}/graft.css`
await writeFile(cssPath, await scopeCss(await readFile(cssPath, "utf8")))

await writeFile(
  "dist/_headers",
  [
    "/tools/graft/app/_app/*",
    "  x-served-by: graft",
    "  X-Content-Type-Options: nosniff",
    "/tools/graft/app/_app/chunks/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/tools/graft/app/_app/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/tools/graft/app/_app/*.map",
    "  X-Robots-Tag: noindex",
    "",
  ].join("\n"),
)
console.log("postbuild: scoped graft.css, wrote dist/_headers")
