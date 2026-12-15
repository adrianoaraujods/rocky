import "@rocky/ui/globals.css"

import { App, vaultFileReader } from "@rocky/app"
import {
  createTauriClient,
  createTauriTerminals,
  pickFolderVault,
} from "@rocky/client/tauri"
import { createTauriWebPages } from "@rocky/client/web-pages"
import { createPackageReader } from "@rocky/engine"
import { browserPackageCache, createWebEngine } from "@rocky/engine/web"
import { invoke } from "@tauri-apps/api/core"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { readSystemFontFamily } from "./system-fonts.ts"

const root = document.getElementById("root")
if (!root) throw new Error("#root element is missing from index.html")

// The Typst engine runs as WASM in a Web Worker inside the webview, as on the
// web (ADR-0015). It asks this shell for what a note needs: `@preview`
// packages come from Typst Universe, font families the bundled fonts lack
// come from the system's fonts, and vault files (`#import`, `#include`,
// `#image`) are answered from the open vault through the `vaultFileReader`
// holder below (issue #68), which `App` points at the client as it changes.
const readPackage = createPackageReader({ cache: browserPackageCache() })
const vaultFiles = vaultFileReader()
const webEngine = createWebEngine({
  readFile: async (request) => {
    switch (request.kind) {
      case "package":
        return readPackage(request.spec)
      case "font":
        return readSystemFontFamily(request.family)
      case "source":
      case "file":
        return vaultFiles.read(request)
      default:
        return null
    }
  },
})

// Under a launch test, every compile the app asks for is timed.
const launchTest = window.rockyLaunchTest
  ? await import("./launch-test.ts")
  : undefined
const timed = launchTest?.timeCompiles(webEngine)
const engine = timed ?? webEngine

// The vault core runs natively in this shell and answers Tauri commands
// (ADR-0016). Vaults are folders on the device, picked with the system
// dialog.
const client = createTauriClient()

// Terminals (issue #99) are a desktop feature: a shell in a pseudo-terminal
// that the shell's Rust side runs. Android has none.
const platform = /android/i.test(navigator.userAgent) ? "android" : "desktop"
const terminals = platform === "desktop" ? createTauriTerminals() : undefined
const webPages = platform === "desktop" ? createTauriWebPages() : undefined

createRoot(root).render(
  <StrictMode>
    <App
      engine={engine}
      client={client}
      pickVault={pickFolderVault}
      pickFileInSystemApp={
        platform === "desktop"
          ? async () => {
              await invoke("pick_file")
            }
          : undefined
      }
      vaultFiles={vaultFiles}
      platform={platform}
      terminals={terminals}
      webPages={webPages}
      // `open-external` plugins open links in the system browser through the
      // opener plugin, whose default permission allows web and mailto links.
      openExternal={(url) => invoke("plugin:opener|open_url", { url })}
    />
  </StrictMode>,
)

if (launchTest && timed && window.rockyLaunchTest)
  void launchTest.runLaunchTest(timed, client, window.rockyLaunchTest)
