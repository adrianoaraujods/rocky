import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// `tauri dev` loads the app from this server (`devUrl` in
// src-tauri/tauri.conf.json); `tauri build` bundles `dist/`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The engine's worker (@rocky/engine/web) is an ES module that imports the
  // WASM bindings.
  worker: { format: "es" },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
})
