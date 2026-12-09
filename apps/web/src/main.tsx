import "@rocky/ui/globals.css"

import { App } from "@rocky/app"
import { servedByServer } from "@rocky/client/http"
import { createWebClient } from "@rocky/client/web"
import { createPackageReader } from "@rocky/engine"
import { browserPackageCache, createWebEngine } from "@rocky/engine/web"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { ServerApp } from "./server-app.tsx"

const root = document.getElementById("root")
if (!root) throw new Error("#root element is missing from index.html")

// The Typst engine runs in a Web Worker on every platform (ADR-0015). It asks
// this shell for files a note needs: `@preview` packages are downloaded from
// Typst Universe once and kept in Cache Storage. Vault files (`#import`,
// `#include`, `#image`) will come through the client interface.
const readPackage = createPackageReader({ cache: browserPackageCache() })
const engine = createWebEngine({
  readFile: async (request) =>
    request.kind === "package" ? readPackage(request.spec) : null,
})

// Served by a Rocky server (apps/server), the vault core runs natively there
// and the app reaches it over HTTP after signing in. Otherwise rocky-core
// runs as WASM in its own Web Worker, and browser vaults live in OPFS
// (ADR-0016, ADR-0019).
createRoot(root).render(
  <StrictMode>
    {servedByServer() ? (
      <ServerApp engine={engine} />
    ) : (
      <App engine={engine} client={createWebClient()} />
    )}
  </StrictMode>,
)
