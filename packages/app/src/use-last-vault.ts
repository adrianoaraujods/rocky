import { type VaultRef, vaultName } from "@rocky/client"
import { useState } from "react"

import { vaultKey } from "./vault-key.ts"

export type LastVault = {
  /**
   * Why the device may not start on the vault opened last, which it could not
   * save, until that is put right.
   */
  problem: string | undefined
  /** `vault` opened; `unsaved` is why the device could not save that. */
  opened: (vault: VaultRef, unsaved: string | undefined) => void
  /** `vault` is off the recent vaults, so Rocky no longer starts on it. */
  removed: (vault: VaultRef) => void
}

/** Whether the device remembers which vault was opened last. */
export function useLastVault(): LastVault {
  const [problem, setProblem] = useState<{ vault: VaultRef; text: string }>()
  return {
    problem: problem?.text,
    opened(vault, unsaved) {
      setProblem(
        unsaved === undefined
          ? undefined
          : {
              vault,
              text: `Rocky could not save that ${vaultName(vault)} was opened, so it may not open it when it starts, nor list it in the recent vaults: ${unsaved}`,
            },
      )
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
