import "@rocky/ui/globals.css"

import { App } from "@rocky/app"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

const root = document.getElementById("root")
if (!root) throw new Error("#root element is missing from index.html")

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
