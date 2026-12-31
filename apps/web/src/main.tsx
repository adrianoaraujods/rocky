import "@rocky/ui/globals.css"

import { App, vaultFileReader } from "@rocky/app"
import { servedByServer } from "@rocky/client/http"
import { createWebClient, webFolderPicker } from "@rocky/client/web"
import { createPackageReader, type EngineOptions } from "@rocky/engine"
import {
  browserPackageCache,
  createWebEngine,
  createWebPdfExporter,
} from "@rocky/engine/web"
import { createWebSpelling } from "@rocky/spelling/web"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { ServerApp } from "./server-app.tsx"

const root = document.getElementById("root")
if (!root) throw new Error("#root element is missing from index.html")

// The Typst engine runs in a Web Worker on every platform (ADR-0015). It asks
// this shell for files a note needs: `@preview` packages are downloaded from
// Typst Universe once and kept in Cache Storage; vault files (`#import`,
// `#include`, `#image`) are answered from the open vault through the
// `vaultFileReader` holder below (issue #68), which `App` points at the
// client as it changes.
const readPackage = createPackageReader({ cache: browserPackageCache() })
const vaultFiles = vaultFileReader()
const engineOptions: EngineOptions = {
  readFile: async (request) => {
    switch (request.kind) {
      case "package":
        return readPackage(request.spec)
      case "source":
      case "file":
        return vaultFiles.read(request)
      default:
        return null
    }
  },
}
const engine = createWebEngine(engineOptions)
const makePdf = createWebPdfExporter(engineOptions)
const spelling = createWebSpelling()

// Served by a Rocky server (apps/server), the vault core runs natively there
// and the app reaches it over HTTP after signing in. Otherwise rocky-core
// runs as WASM in its own Web Worker, and browser vaults live in OPFS
// (ADR-0016, ADR-0019). Where the browser can pick a real folder (Chromium),
// that is offered too; recent vaults and the picked folders' handles are kept
// in IndexedDB.
createRoot(root).render(
  <StrictMode>
    {servedByServer() ? (
      <ServerApp
        engine={engine}
        makePdf={makePdf}
        spelling={spelling}
        vaultFiles={vaultFiles}
      />
    ) : (
      <App
        engine={engine}
        makePdf={makePdf}
        spelling={spelling}
        client={createWebClient()}
        pickVault={webFolderPicker()}
        offerBrowserVault
        vaultFiles={vaultFiles}
      />
    )}
  </StrictMode>,
)
