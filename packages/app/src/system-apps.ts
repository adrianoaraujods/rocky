import type { Client } from "@rocky/client"
import type { RefObject } from "react"

import type { copyPath } from "./copy-path.ts"
import type { PluginPlatform } from "./plugins.ts"
import { messageOf } from "./tab-state.tsx"

/** What hands a file or folder of the vault to the system's other programs. */
export type SystemApps = {
  /** Opens a file in its default app; undefined where the shell cannot. */
  openInApp?: (path: string) => void
  /** Shows a file or folder in the system's file manager; as above. */
  showInExplorer?: (path: string) => void
}

export function useSystemApps({
  client,
  platform,
  saveFile,
  visit,
  setNotice,
}: {
  client: Client | undefined
  platform: PluginPlatform
  /** Saves what is typed in the file; fails when an edit cannot be saved. */
  saveFile: (path: string) => Promise<void>
  /** Which opening of a vault this is: another one once the vault was left. */
  visit: RefObject<number>
  setNotice: Parameters<typeof copyPath>[2]
}): SystemApps {
  if (!client || platform !== "desktop") return {}

  /** Says that `path` `failed`, until the same works for it. */
  const attempt = async (
    path: string,
    failed: string,
    act: () => Promise<void>,
  ) => {
    const message = `${path} ${failed}: `
    try {
      await act()
      setNotice((shown) => (shown?.startsWith(message) ? undefined : shown))
    } catch (cause) {
      setNotice(message + messageOf(cause))
    }
  }

  return {
    openInApp:
      client.openFile &&
      ((path) =>
        void attempt(
          path,
          "could not be opened in its default app",
          async () => {
            const asked = visit.current
            await saveFile(path)
            // The next vault may have a file at this path too.
            if (visit.current === asked) await client.openFile?.(path)
          },
        )),
    showInExplorer:
      client.showInExplorer &&
      ((path) =>
        void attempt(
          path,
          "could not be shown in the system explorer",
          async () => client.showInExplorer?.(path),
        )),
  }
}
