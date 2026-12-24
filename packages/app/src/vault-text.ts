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
