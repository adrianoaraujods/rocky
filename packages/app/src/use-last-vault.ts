import { type Client, type VaultRef, vaultName } from "@rocky/client"
import { useRef, useState } from "react"

import { vaultKey } from "./vault-key.ts"

export type LastVault = {
  /**
   * Why the device may not start on the vault it should, until that is put
   * right: it could not save which one is open, or that the user left it.
   */
  problem: string | undefined
  /** `vault` opened; `unsaved` is why the device could not save that. */
  opened: (vault: VaultRef, unsaved: string | undefined) => void
  /** Has Rocky start on the picker, as the user left `vault`. */
  forget: (vault: VaultRef) => Promise<void>
  /** `vault` is off the recent vaults, so Rocky no longer starts on it. */
  removed: (vault: VaultRef) => void
}

/** Which vault `client`'s device remembers as the open one. */
export function useLastVault(client: Client | undefined): LastVault {
  const [problem, setProblem] = useState<{ vault: VaultRef; text: string }>()
  // Only the latest change counts: an answer to an older one says nothing.
  const changes = useRef(0)
  return {
    problem: problem?.text,
    opened(vault, unsaved) {
      changes.current += 1
      setProblem(
        unsaved === undefined
          ? undefined
          : {
              vault,
              text: `Rocky could not save that ${vaultName(vault)} was opened, so it may not open it when it starts, nor list it in the recent vaults: ${unsaved}`,
            },
      )
    },
    async forget(vault) {
      const change = ++changes.current
      let failed: typeof problem
      try {
        await client?.forgetLastVault?.(vault)
      } catch (cause) {
        failed = {
          vault,
          text: `${vaultName(vault)} could not be forgotten, so Rocky may open it when it starts: ${String(cause)}`,
        }
      }
      if (change === changes.current) setProblem(failed)
    },
    removed(vault) {
      setProblem((current) =>
        current && vaultKey(current.vault) === vaultKey(vault)
          ? undefined
          : current,
      )
    },
  }
}
