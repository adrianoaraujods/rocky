import { defineConfig } from "vitest/config"

// The spreadsheet page of the spreadsheet plugin (ADR-0029): one script and
// one stylesheet, both self-contained. The page runs in a frame whose CSP
// allows no other file to load, so every font and image is inlined and the
// dynamic imports of the libraries are folded into the script.
export default defineConfig(({ command }) => ({
  // Only the build bundles Univer; the tests run the plain modules.
  define:
    command === "build"
      ? {
          "process.env.NODE_ENV": JSON.stringify("production"),
          // A bundled script has no URL of its own.
          "import.meta.url": "undefined",
        }
      : {},
  build: {
    target: "es2022",
    lib: {
      entry: "src/main.ts",
      formats: ["iife"],
      name: "RockySpreadsheet",
      fileName: () => "frame.js",
      cssFileName: "frame",
    },
    cssCodeSplit: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  test: { environment: "node" },
}))
