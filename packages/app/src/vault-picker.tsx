import { type Client, type VaultRef, vaultName } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { FolderOpenIcon } from "lucide-react"
import { useEffect, useState } from "react"

import { useHeldWhilePressed } from "./use-pressed.ts"

/** The browser vault the web app opens (one per browser). */
const BROWSER_VAULT: VaultRef = { kind: "browser", name: "My vault" }

export type VaultPickerProps = {
  client: Client
  /**
   * Asks the user for a vault (the desktop's folder dialog); undefined when
   * they cancel. Without one, the browser vault is offered.
   */
  pickVault?: () => Promise<VaultRef | undefined>
  /** What the button that calls `pickVault` says; "Open folder…" by default. */
  pickVaultLabel?: string
  /** Offers the browser vault next to `pickVault` too. */
  offerBrowserVault?: boolean
  onOpen: (vault: VaultRef) => void
  onError: (message: string) => void
}

/** Ways to open a vault: a new one, or one opened recently. */
export function VaultPicker({
  client,
  pickVault,
  pickVaultLabel = "Open folder…",
  offerBrowserVault = !pickVault,
  onOpen,
  onError,
}: VaultPickerProps) {
  // Undefined until read, so the first-run text doesn't flash for others.
  const [read, setRecent] = useState<VaultRef[]>()
  const recent = useHeldWhilePressed(read)

  useEffect(() => {
    let current = true
    client.recentVaults().then(
      (vaults) => current && setRecent(vaults),
      () => current && setRecent([]),
    )
    return () => {
      current = false
    }
  }, [client])

  async function pick() {
    if (!pickVault) return
    try {
      const vault = await pickVault()
      if (vault) onOpen(vault)
    } catch (cause) {
      onError(`No folder could be picked: ${String(cause)}`)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {recent?.length === 0 && (
        <div className="flex flex-col gap-1 px-2 pt-1">
          <h2 className="font-medium">Open a vault to start</h2>
          <p className="text-muted-foreground text-xs">
            A vault holds your notes as plain files in folders. Open one you
            have, or an empty one to begin.
          </p>
        </div>
      )}
      {pickVault && (
        <Button className="w-full" onClick={pick}>
          {pickVaultLabel}
        </Button>
      )}
      {offerBrowserVault && (
        <div className="flex flex-col gap-1">
          <Button
            variant={pickVault ? "outline" : "default"}
            className="w-full"
            aria-describedby="browser-vault-help"
            onClick={() => onOpen(BROWSER_VAULT)}
          >
            Open browser vault
          </Button>
          <p
            id="browser-vault-help"
            className="text-muted-foreground px-2 text-xs"
          >
            Kept inside this browser, with no folder to pick.
          </p>
        </div>
      )}
      {recent && recent.length > 0 && (
        <section className="flex flex-col gap-1">
          <h2
            id="recent-vaults"
            className="text-muted-foreground px-2 text-xs font-medium"
          >
            Recent vaults
          </h2>
          <ul aria-labelledby="recent-vaults" className="flex flex-col gap-0.5">
            {recent.map((vault) => (
              <li key={vaultKey(vault)}>
                <button
                  type="button"
                  className="hover:bg-muted focus-visible:ring-ring/50 flex w-full flex-col items-start rounded-md px-2 py-1 text-left outline-none focus-visible:ring-3"
                  onClick={() => onOpen(vault)}
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <FolderOpenIcon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{vaultName(vault)}</span>
                  </span>
                  {vault.kind === "folder" && (
                    <span className="text-muted-foreground w-full truncate text-xs">
                      {vault.path}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/** A key that tells recent vaults apart, whatever their kind. */
function vaultKey(vault: VaultRef): string {
  return JSON.stringify(vault)
}
