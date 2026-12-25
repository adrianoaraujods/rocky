import { type Client, type VaultRef, vaultName } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { FolderOpenIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { messageOf } from "./tab-state.tsx"
import { useHeldWhilePressed } from "./use-pressed.ts"
import { vaultKey } from "./vault-key.ts"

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
  /** `vault` is no longer among the recent vaults. */
  onRemoved?: (vault: VaultRef) => void
  onError: (message: string) => void
}

/** Ways to open a vault: a new one, or one opened recently. */
export function VaultPicker({
  client,
  pickVault,
  pickVaultLabel = "Open folder…",
  offerBrowserVault = !pickVault,
  onOpen,
  onRemoved,
  onError,
}: VaultPickerProps) {
  // Undefined until read, so the first-run text doesn't flash for others.
  const [read, setRecent] = useState<VaultRef[]>()
  const listed = useHeldWhilePressed(read)
  // Those the user took off the list since it was read, by their keys.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set())
  const recent = listed?.filter((vault) => !removed.has(vaultKey(vault)))
  /** Why vaults could not be taken off the list, by their keys. */
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(
    new Map(),
  )
  /** The list could not be read, and why; no reason while it is read again. */
  const [unread, setUnread] = useState<{ reason?: string }>()
  const retry = useRef<HTMLButtonElement>(null)
  // Counts the times the list was asked for.
  const [reading, setReading] = useState(0)
  const picker = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let current = true
    client.recentVaults().then(
      (vaults) => {
        if (!current) return
        // The focus would go with the button.
        if (retry.current && retry.current === document.activeElement)
          picker.current?.querySelector("button")?.focus()
        setRecent(vaults)
        setUnread(undefined)
      },
      (cause: unknown) => current && setUnread({ reason: messageOf(cause) }),
    )
    return () => {
      current = false
    }
  }, [client, reading])

  async function pick() {
    if (!pickVault) return
    try {
      const vault = await pickVault()
      if (vault) onOpen(vault)
    } catch (cause) {
      onError(`No folder could be picked: ${String(cause)}`)
    }
  }

  /** Takes `vault`, whose entry is `entry`, off the list at once. */
  async function remove(vault: VaultRef, entry: Element | null) {
    const key = vaultKey(vault)
    // The focus would go with the entry: it goes to the same button of the
    // next one, or to the first way to open a vault when there is none.
    const next = entry?.nextElementSibling ?? entry?.previousElementSibling
    const focus =
      next?.querySelector<HTMLElement>("[data-remove]") ??
      picker.current?.querySelector("button")
    focus?.focus()
    setRemoved((keys) => new Set(keys).add(key))
    setFailures((all) => without(all, key))
    try {
      await client.removeRecentVault?.(vault)
      onRemoved?.(vault)
    } catch (cause) {
      setRemoved((keys) => new Set([...keys].filter((known) => known !== key)))
      setFailures((all) =>
        new Map(all).set(
          key,
          `${vaultName(vault)} could not be removed from the recent vaults: ${String(cause)}`,
        ),
      )
    }
  }

  return (
    <div ref={picker} className="flex flex-col gap-3">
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
      {unread && (
        <div className="flex flex-col items-start gap-2 px-2">
          {unread.reason !== undefined && (
            <p role="alert" className="text-destructive wrap-anywhere">
              The recent vaults could not be read: {unread.reason}
            </p>
          )}
          <Button
            ref={retry}
            variant="outline"
            size="sm"
            onClick={() => {
              setUnread({})
              setReading((times) => times + 1)
            }}
          >
            Try again
          </Button>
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
          {failures.size > 0 && (
            <div role="alert" className="text-destructive px-2 py-1">
              {[...failures].map(([key, failure]) => (
                <p key={key}>{failure}</p>
              ))}
            </div>
          )}
          <ul aria-labelledby="recent-vaults" className="flex flex-col gap-0.5">
            {recent.map((vault) => (
              <li key={vaultKey(vault)} className="group/vault relative">
                <button
                  type="button"
                  className={`hover:bg-muted focus-visible:ring-ring/50 flex w-full flex-col items-start rounded-md px-2 py-1 text-left outline-none focus-visible:ring-3 ${client.removeRecentVault ? "pr-9 pointer-coarse:pr-11" : ""}`}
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
                {client.removeRecentVault && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    data-remove
                    aria-label={`Remove ${vaultName(vault)} from recent vaults`}
                    title="Remove from recent vaults"
                    className="text-muted-foreground not-any-pointer-coarse:not-group-hover/vault:not-group-has-focus-visible/vault:opacity-0 absolute inset-y-0 right-1 my-auto pointer-coarse:size-9"
                    onClick={(event) =>
                      void remove(vault, event.currentTarget.closest("li"))
                    }
                  >
                    <XIcon aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function without<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  return new Map([...map].filter(([known]) => known !== key))
}
