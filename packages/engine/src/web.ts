/**
 * The engine for browsers and webviews: `rocky-engine` in a module Web
 * Worker. Bundlers that understand `new URL(..., import.meta.url)` workers
 * (Vite) bundle the worker, the WASM and the fonts.
 */
import { createEngine } from "./client.ts"
import type { Engine, EngineOptions } from "./types.ts"

export function createWebEngine(options?: EngineOptions): Engine {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
    name: "rocky-engine",
  })
  return createEngine(worker, options)
}
