import type { Client } from "@rocky/client"

/**
 * The text of a vault file, read through the same client on every platform. A
 * byte order mark is left out; `writeFile` keeps the one the file has.
 */
export async function readVaultText(
  client: Pick<Client, "readFile">,
  path: string,
  name = path.slice(path.lastIndexOf("/") + 1),
): Promise<string> {
  const bytes = await client.readFile(path)
  if (!bytes) throw new Error(`${name} is no longer in the vault.`)
  return editableText(bytes, name)
}

/**
 * The text in the `bytes` of the file `name`. Throws when they are not UTF-8:
 * saving what can be read of them would lose the rest.
 */
export function editableText(bytes: Uint8Array, name: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${name} is not UTF-8 text, so it can't be edited here.`)
  }
}

/** The texts written in the vault's files through some of its clients. */
export type TextWrites = {
  /** Calls `listener` as soon as each is written; the result stops it. */
  subscribe(listener: (path: string, text: string) => void): () => void
  /**
   * `client`, telling the text of each file written through it, as
   * `readVaultText` would read it. A file that is not text is left out.
   */
  through(client: Client): Client
}

export function textWrites(): TextWrites {
  const listeners = new Set<(path: string, text: string) => void>()
  const tell = (path: string, text: string) => {
    for (const listener of listeners)
      try {
        listener(path, text)
      } catch (cause) {
        // The write itself landed.
        console.warn(`A change to ${path} could not be shown: ${String(cause)}`)
      }
  }
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    through(client) {
      const writes: Partial<Client> = {
        async writeFile(path, text, base) {
          await client.writeFile(path, text, base)
          tell(path, text.replace(/^\uFEFF/, ""))
        },
        async writeFileBytes(path, bytes, base) {
          await client.writeFileBytes(path, bytes, base)
          let text: string
          try {
            text = editableText(bytes, path)
          } catch {
            return
          }
          tell(path, text)
        },
      }
      return Object.assign(Object.create(client) as Client, writes)
    },
  }
}
