import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vitest/config"

const FONTS = new URL(
  "./node_modules/@excalidraw/excalidraw/dist/prod/fonts/",
  import.meta.url,
)

/**
 * Excalidraw names its fonts by relative path and loads them from a server.
 * The frame has none, so each font becomes a `data:` URL in the script (the
 * frame's CSP allows `font-src data:`), except the CJK fonts, which are too
 * large; text in those falls back to a system font.
 */
function inlineExcalidrawFonts(): Plugin {
  return {
    name: "inline-excalidraw-fonts",
    renderChunk(code) {
      return code.replace(
        /"\.\/fonts\/((?!Xiaolai\/)[A-Za-z]+\/[^"/]+\.woff2)"/g,
        (_, file: string) =>
          `"data:font/woff2;base64,${readFileSync(new URL(file, FONTS)).toString("base64")}"`,
      )
    },
  }
}

// The drawing page of the Excalidraw plugin (ADR-0029): one script and one
// stylesheet, both self-contained. The page runs in a frame whose CSP allows
// no other file to load, so every font and image is inlined and the dynamic
// imports Excalidraw makes are folded into the script.
export default defineConfig(({ command }) => ({
  plugins: [react(), inlineExcalidrawFonts()],
  // Only the build bundles Excalidraw; the tests run the plain modules.
  define:
    command === "build"
      ? {
          "process.env.NODE_ENV": JSON.stringify("production"),
          // A bundled script has no URL of its own (Excalidraw's export
          // workers use it).
          "import.meta.url": "undefined",
        }
      : {},
  resolve: {
    alias: {
      "@braintree/sanitize-url": fileURLToPath(
        new URL("./src/sanitize-url.ts", import.meta.url),
      ),
      "@excalidraw/mermaid-to-excalidraw": fileURLToPath(
        new URL("./src/mermaid-stub.ts", import.meta.url),
      ),
    },
  },
  build: {
    target: "es2022",
    lib: {
      entry: "src/main.tsx",
      formats: ["iife"],
      name: "RockyExcalidraw",
      fileName: () => "frame.js",
      cssFileName: "frame",
    },
    cssCodeSplit: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  test: { environment: "node" },
}))
