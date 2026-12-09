/// <reference lib="webworker" />
/**
 * The Web Worker that runs `rocky-core` (as `rocky-wasm`) for the web
 * (ADR-0016). Browser vaults live in OPFS.
 */
import init, * as wasm from "../wasm/rocky_wasm.js"
import wasmUrl from "../wasm/rocky_wasm_bg.wasm?url"
import { serveVault } from "./serve.ts"
import { browserVaultStorage } from "./storage.ts"
import { ClientError } from "./types.ts"

serveVault(self, {
  load: async () => {
    await init({ module_or_path: wasmUrl })
    return wasm
  },
  openStorage: async (vault) => {
    if (vault.kind !== "browser")
      throw new ClientError(
        "InvalidPath",
        "Only browser vaults can be opened on the web",
      )
    const { name } = vault
    if (!name || name === "." || name === ".." || /[/\\]/.test(name))
      throw new ClientError("InvalidPath", `"${name}" is not a vault name`)
    return browserVaultStorage(name)
  },
})
