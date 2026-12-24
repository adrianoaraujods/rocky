import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

/**
 * `vite preview`, which the end-to-end tests run against, compresses each file
 * anew for each page. For the engine's 38 MB that keeps a core busy for seconds,
 * on the machine that also runs the browser, and saves nothing there.
 */
const uncompressedPreview: Plugin = {
  name: "uncompressed-preview",
  configurePreviewServer(server) {
    server.middlewares.use((request, _response, next) => {
      delete request.headers["accept-encoding"]
      next()
    })
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss(), uncompressedPreview],
  // The engine's worker (@rocky/engine/web) is an ES module that imports the
  // WASM bindings.
  worker: { format: "es" },
})
