/// <reference lib="webworker" />
/** The Web Worker that checks spelling. */
import init, { sha256, Speller } from "../wasm/rocky_spelling.js"
import wasmUrl from "../wasm/rocky_spelling_bg.wasm?url"
import { DICTIONARIES } from "./dictionaries.ts"
import { serveSpelling } from "./serve.ts"
import { browserDictionaries } from "./store.ts"

serveSpelling(self, {
  load: async () => {
    await init({ module_or_path: wasmUrl })
    return { Speller, sha256 }
  },
  dictionaries: DICTIONARIES,
  store: browserDictionaries(),
  fetch: (url) => fetch(url),
})
