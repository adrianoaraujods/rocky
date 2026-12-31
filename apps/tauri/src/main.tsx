import "@rocky/ui/globals.css"

import { App, joinMain, vaultFileReader } from "@rocky/app"
import {
  createTauriClient,
  createTauriPagePrinter,
  createTauriSelectedFiles,
  createTauriTemplateScripts,
  createTauriTerminals,
  pickFolderVault,
} from "@rocky/client/tauri"
import { createTauriWebPages } from "@rocky/client/web-pages"
import { createTauriWindow } from "@rocky/client/window"
import { createTauriWindows } from "@rocky/client/windows"
import { createPackageReader, type EngineOptions } from "@rocky/engine"
import {
  browserPackageCache,
  createWebEngine,
  createWebPdfExporter,
} from "@rocky/engine/web"
import { invoke } from "@tauri-apps/api/core"
import { createWebSpelling } from "@rocky/spelling/web"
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
const engineOptions: EngineOptions = {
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
}
const webEngine = createWebEngine(engineOptions)
const makePdf = createWebPdfExporter(engineOptions)
const spelling = createWebSpelling()

// Under a launch test, every compile the app asks for is timed.
const launchTest = window.rockyLaunchTest
  ? await import("./launch-test.ts")
  : undefined
const timed = launchTest?.timeCompiles(webEngine)
const engine = timed ?? webEngine

const platform = /android/i.test(navigator.userAgent) ? "android" : "desktop"
// The app draws its window's frame, unless the user chose the desktop's
// (ADR-0033).
const appWindow = platform === "desktop" ? await createTauriWindow() : undefined
// This window may be one beside the main one, which then says what it shows
// (ADR-0046).
const windows =
  platform === "desktop"
    ? await joinMain(await createTauriWindows())
    : undefined
// The main window has nothing for it: its vault closed meanwhile.
if (platform === "desktop" && !windows) await appWindow?.close()

// The vault core runs natively in this shell and answers Tauri commands
// (ADR-0016). Vaults are folders on the device, picked with the system
// dialog.
const tauriClient = createTauriClient()
// A launch test starts with no vault open, whatever was opened on the device,
// and a window beside the main one with the vault that one has open.
const client =
  launchTest || windows?.joined
    ? { ...tauriClient, lastVault: undefined }
    : tauriClient

// Terminals (issue #99) are a desktop feature: a shell in a pseudo-terminal
// that the shell's Rust side runs. Android has none.
const terminals = platform === "desktop" ? createTauriTerminals() : undefined
const webPages = platform === "desktop" ? createTauriWebPages() : undefined

createRoot(root).render(
  <StrictMode>
    <App
      engine={engine}
      makePdf={makePdf}
      pagePrinter={createTauriPagePrinter()}
      spelling={spelling}
      client={client}
      pickVault={pickFolderVault}
      selectedFiles={
        platform === "desktop" ? createTauriSelectedFiles() : undefined
      }
      vaultFiles={vaultFiles}
      platform={platform}
      terminals={terminals}
      templateScripts={
        platform === "desktop" ? createTauriTemplateScripts() : undefined
      }
      webPages={webPages}
      appWindow={appWindow}
      windows={windows}
      // `open-external` plugins open links in the system browser through the
      // opener plugin, whose default permission allows web and mailto links.
      openExternal={(url) => invoke("plugin:opener|open_url", { url })}
    />
  </StrictMode>,
)

if (launchTest && timed && window.rockyLaunchTest)
  void launchTest.runLaunchTest(timed, tauriClient, window.rockyLaunchTest)
