/**
 * The client for browsers: `rocky-core` in a module Web Worker, with browser
 * vaults in OPFS. Bundlers that understand `new URL(..., import.meta.url)`
 * workers (Vite) bundle the worker and the WASM.
 */
import type { Client } from "./types.ts"
import { createWorkerClient } from "./worker-client.ts"

export function createWebClient(): Client {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
    name: "rocky-core",
  })
  return createWorkerClient(worker)
}
