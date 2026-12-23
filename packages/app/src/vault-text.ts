import type { Client } from "@rocky/client"

/**
 * The text of a vault file, read through the same client on every platform. A
 * byte order mark is left out; `writeFile` keeps the one the file has.
 */
export async function readVaultText(
  client: Pick<Client, "readFile">,
  path: string,
): Promise<string> {
  const name = path.slice(path.lastIndexOf("/") + 1)
  const bytes = await client.readFile(path)
  if (!bytes) throw new Error(`${name} is no longer in the vault.`)
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${name} is not UTF-8 text, so it can't be edited here.`)
  }
}
