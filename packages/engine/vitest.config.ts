import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    // Each file instantiates the engine's WASM and compiles real notes.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
