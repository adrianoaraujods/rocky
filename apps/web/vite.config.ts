import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The engine's worker (@rocky/engine/web) is an ES module that imports the
  // WASM bindings.
  worker: { format: "es" },
})
