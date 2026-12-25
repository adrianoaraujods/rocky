/** The server the journeys run against: shared by the config and the tests. */
import { join, resolve } from "node:path"

/** ROCKY_SERVER_E2E_PORT lets parallel checkouts run their own server. */
export const port = Number(process.env.ROCKY_SERVER_E2E_PORT ?? 4183)

/** A throwaway password for the test server, never a real one. */
export const password = process.env.ROCKY_E2E_PASSWORD ?? "rocky-e2e-only"

/**
 * The vault folder, one per port, seeded afresh each time the server starts. It
 * is outside `apps`, where Playwright looks for specs: a parallel run would trip
 * over folders that come and go.
 */
export const vault = resolve(
  import.meta.dirname,
  `../../../test-results/vault-${port}`,
)

/** The text of the note at `path` in the vault. */
export function vaultFile(path: string): string {
  return join(vault, path)
}

/** One note per browser, so the projects can run side by side. */
export const seed: Record<string, string> = {
  "Ideas.typ": "= Ideas\n",
  "Journeys/chromium.typ": "= Chromium\n\nA note for Chromium.\n",
  "Journeys/firefox.typ": "= Firefox\n\nA note for Firefox.\n",
}
