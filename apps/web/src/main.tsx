import "@rocky/ui/globals.css"

import { App } from "@rocky/app"
import { createWebEngine } from "@rocky/engine/web"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

const root = document.getElementById("root")
if (!root) throw new Error("#root element is missing from index.html")

// The Typst engine runs in a Web Worker on every platform (ADR-0015).
const engine = createWebEngine()

createRoot(root).render(
  <StrictMode>
    <App engine={engine} />
  </StrictMode>,
)
