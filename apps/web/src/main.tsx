import "@rocky/ui/globals.css"

import { App } from "@rocky/app"
import { createPackageReader } from "@rocky/engine"
import { browserPackageCache, createWebEngine } from "@rocky/engine/web"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

const root = document.getElementById("root")
if (!root) throw new Error("#root element is missing from index.html")

// The Typst engine runs in a Web Worker on every platform (ADR-0015). It asks
// this shell for files a note needs: `@preview` packages are downloaded from
// Typst Universe once and kept in Cache Storage. Vault files (`#import`,
// `#include`, `#image`) come through the client interface once vaults exist
// (M1); until then there are none.
const readPackage = createPackageReader({ cache: browserPackageCache() })
const engine = createWebEngine({
  readFile: async (request) =>
    request.kind === "package" ? readPackage(request.spec) : null,
})

createRoot(root).render(
  <StrictMode>
    <App engine={engine} />
  </StrictMode>,
)
