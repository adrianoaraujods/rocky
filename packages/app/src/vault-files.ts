import type { Client } from "@rocky/client"
import type { FileContents, FileRequest } from "@rocky/engine"

/**
 * The open vault's client, behind a mutable holder (issue #68). The engine
 * is created before any client exists, so its `readFile` answers source and
 * file requests through this holder; `setClient` points it at the client
 * once one is open, and at `null` when none is.
 */
export type VaultFileReader = {
  /**
   * Answers an engine request from the open vault: the bytes of a `source`
   * or `file` at its vault-root path, or `null` when no client is set or the
   * vault does not have the file. Package and font requests are the shells'
   * own and answer `null` here.
   */
  read(request: FileRequest): Promise<FileContents>
  /** Points the reader at `client`, or `null` when no vault is open. */
  setClient(client: Client | null): void
}

/** A {@link VaultFileReader} over a client the app sets later. */
export function vaultFileReader(): VaultFileReader {
  let client: Client | null = null
  return {
    read: async (request) => {
      switch (request.kind) {
        case "source":
        case "file": {
          const current = client
          if (!current) return null
          // The engine's paths are vault-root paths with a leading slash
          // (`/folder/x.typ`); the client's `readFile` takes them without.
          return current.readFile(request.path.replace(/^\//, ""))
        }
        default:
          return null
      }
    },
    setClient: (next) => {
      client = next
    },
  }
}
