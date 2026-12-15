import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

// The drawing page of the Excalidraw plugin (ADR-0029): one script and one
// stylesheet, both self-contained. The page runs in a frame whose CSP allows
// no other file to load, so every font and image is inlined and the dynamic
// imports Excalidraw makes are folded into the script.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
})
