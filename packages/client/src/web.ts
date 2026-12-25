/**
 * The client for browsers: `rocky-core` in a module Web Worker, with browser
 * vaults in OPFS and, in Chromium, picked vaults in real folders (File System
 * Access API). Bundlers that understand `new URL(..., import.meta.url)`
 * workers (Vite) bundle the worker and the WASM.
 */
import { folderPicker, hasAccess, requestAccess } from "./folder-access.ts"
import { type Client, ClientError, type VaultRef } from "./types.ts"
import { keepPickedFolder, pickedFolder } from "./vault-store.ts"
import { createWorkerClient } from "./worker-client.ts"

export function createWebClient(): Client {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
    name: "rocky-core",
  })
  const client = createWorkerClient(worker)
  return {
    ...client,
    async lastVault() {
      const vault = (await client.lastVault?.()) ?? null
      if (vault?.kind !== "picked") return vault
      // Asking for access takes a click, so the user opens that folder from
      // the recent vaults, where it is the first.
      const handle = await pickedFolder(vault.id)
      return handle && !(await hasAccess(handle)) ? null : vault
    },
    async openVault(vault) {
      // The browser forgets folder access when the page closes, and only
      // the page can ask again (it takes the click that opened the vault).
      if (vault.kind === "picked") {
        const handle = await pickedFolder(vault.id)
        if (handle && !(await requestAccess(handle)))
          throw new ClientError(
            "PermissionDenied",
            `Rocky was not given access to the folder "${vault.name}"`,
          )
      }
      return client.openVault(vault)
    },
  }
}

/**
 * Asks the user for a folder to open as a vault, with the browser's folder
 * picker; undefined when they cancel. Undefined itself where browsers cannot
 * pick folders (Firefox, Safari): those offer browser vaults only.
 */
export function webFolderPicker():
  | (() => Promise<VaultRef | undefined>)
  | undefined {
  const showDirectoryPicker = folderPicker()
  if (!showDirectoryPicker) return undefined
  return async () => {
    let handle: FileSystemDirectoryHandle
    try {
      handle = await showDirectoryPicker({
        id: "rocky-vault",
        mode: "readwrite",
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError")
        return undefined
      throw error
    }
    return keepPickedFolder(handle)
  }
}
