import type { VaultRef } from "@rocky/client"

/** A key that tells vaults apart, whatever their kind. */
export function vaultKey(vault: VaultRef): string {
  return JSON.stringify(vault)
}
