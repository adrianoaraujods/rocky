import { fileURLToPath } from "node:url"

import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      // The real packages are built pages several megabytes large.
      {
        find: /^@rocky\/excalidraw-frame$/,
        replacement: fileURLToPath(
          new URL("./src/test-excalidraw-frame.ts", import.meta.url),
        ),
      },
      // Not what else it has, which is small.
      {
        find: /^@rocky\/spreadsheet-frame$/,
        replacement: fileURLToPath(
          new URL("./src/test-spreadsheet-frame.ts", import.meta.url),
        ),
      },
    ],
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
  },
})
