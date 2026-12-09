import { type Client, type VaultRef, vaultName } from "@rocky/client";
import { Button } from "@rocky/ui/components/button";
import { FolderOpenIcon } from "lucide-react";
import { useEffect, useState } from "react";

/** The browser vault the web app opens (one per browser). */
const BROWSER_VAULT: VaultRef = { kind: "browser", name: "My vault" };

export type VaultPickerProps = {
  client: Client;
  /**
   * Asks the user for a vault (the desktop's folder dialog); undefined when
   * they cancel. Without one, the browser vault is offered.
   */
  pickVault?: () => Promise<VaultRef | undefined>;
  /** What the button that calls `pickVault` says; "Open folder…" by default. */
  pickVaultLabel?: string;
  /** Offers the browser vault next to `pickVault` too. */
  offerBrowserVault?: boolean;
  onOpen: (vault: VaultRef) => void;
  onError: (message: string) => void;
};

/** Ways to open a vault: a new one, or one opened recently. */
export function VaultPicker({
  client,
  pickVault,
  pickVaultLabel = "Open folder…",
  offerBrowserVault = !pickVault,
  onOpen,
  onError,
}: VaultPickerProps) {
  const [recent, setRecent] = useState<VaultRef[]>([]);

  useEffect(() => {
    let current = true;
    client.recentVaults().then(
      (vaults) => current && setRecent(vaults),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client]);

  async function pick() {
    if (!pickVault) return;
    try {
      const vault = await pickVault();
      if (vault) onOpen(vault);
    } catch (cause) {
      onError(`No folder could be picked: ${String(cause)}`);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {pickVault && (
        <Button variant="outline" className="w-full" onClick={pick}>
          {pickVaultLabel}
        </Button>
      )}
      {offerBrowserVault && (
        <Button
          variant="outline"
          className="w-full"
          onClick={() => onOpen(BROWSER_VAULT)}
        >
          Open browser vault
        </Button>
      )}
      {recent.length > 0 && (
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
                  className="hover:bg-muted flex w-full flex-col items-start rounded-md px-2 py-1 text-left"
                  onClick={() => onOpen(vault)}
                >
                  <span className="flex items-center gap-2">
                    <FolderOpenIcon className="size-4" aria-hidden />
                    {vaultName(vault)}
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
  );
}

/** A key that tells recent vaults apart, whatever their kind. */
function vaultKey(vault: VaultRef): string {
  return JSON.stringify(vault);
}
