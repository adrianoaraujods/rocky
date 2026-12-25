/// <reference lib="webworker" />
/**
 * The Web Worker that runs `rocky-core` (as `rocky-wasm`) for the web
 * (ADR-0016). Browser vaults live in OPFS; picked vaults are folders the user
 * picked, whose handles the page keeps in IndexedDB (`vault-store.ts`).
 */
import init, * as wasm from "../wasm/rocky_wasm.js"
import wasmUrl from "../wasm/rocky_wasm_bg.wasm?url"
import { hasAccess } from "./folder-access.ts"
import { serveVault } from "./serve.ts"
import { browserVaultStorage, directoryStorage } from "./storage.ts"
import { ClientError } from "./types.ts"
import {
  forgetLastVault,
  lastVault,
  pickedFolder,
  recentVaults,
  rememberVault,
  removeRecentVault,
} from "./vault-store.ts"

serveVault(self, {
  load: async () => {
    await init({ module_or_path: wasmUrl })
    return wasm
  },
  openStorage: async (vault) => {
    if (vault.kind === "picked") {
      const handle = await pickedFolder(vault.id)
      if (!handle)
        throw new ClientError(
          "NotFound",
          `The folder "${vault.name}" is no longer known; pick it again`,
        )
      // Only the page can ask the user (it takes a click), and it asks before
      // opening: here access is either granted or refused.
      if (!(await hasAccess(handle)))
        throw new ClientError(
          "PermissionDenied",
          `Rocky has no access to the folder "${vault.name}"`,
        )
      return directoryStorage(handle)
    }
    if (vault.kind !== "browser")
      throw new ClientError(
        "InvalidPath",
        "Only browser and picked vaults can be opened on the web",
      )
    const { name } = vault
    if (!name || name === "." || name === ".." || /[/\\]/.test(name))
      throw new ClientError("InvalidPath", `"${name}" is not a vault name`)
    return browserVaultStorage(name)
  },
  recentVaults,
  removeRecentVault,
  rememberVault,
  lastVault,
  forgetLastVault,
})
