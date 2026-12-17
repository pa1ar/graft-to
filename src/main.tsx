// Entry of the Graft bundle. The page (the 1ar.io shell at /tools/graft/app/,
// or index.html in local dev) renders <div id="graft-root"></div>
// and loads graft.css and this module. Contract: docs/integration.md.
import { createRoot } from "react-dom/client"
import GraftApp from "@graft/components/App"
import "@graft/styles/graft.css"

const root = document.getElementById("graft-root")
if (root) createRoot(root).render(<GraftApp />)
else console.error("[graft] #graft-root not found")
