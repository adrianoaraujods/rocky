import { fileURLToPath } from "node:url"

import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // The real package is a built page several megabytes large.
      "@rocky/excalidraw-frame": fileURLToPath(
        new URL("./src/test-excalidraw-frame.ts", import.meta.url),
      ),
      "@rocky/spreadsheet-frame": fileURLToPath(
        new URL("./src/test-spreadsheet-frame.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
  },
})
