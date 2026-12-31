import { createSpelling, type Spelling } from "./client.ts"
import { DICTIONARIES } from "./dictionaries.ts"

/**
 * Checks spelling in a Web Worker, which starts with the first language
 * chosen. A dictionary that failed is tried again once there is a network.
 */
export function createWebSpelling(): Spelling {
  const spelling = createSpelling(
    () =>
      new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
        name: "rocky-spelling",
      }),
    DICTIONARIES,
  )
  window.addEventListener("online", () => spelling.retry())
  return spelling
}
