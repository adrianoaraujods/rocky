import { type Client, ClientError, type TreeNode } from "@rocky/client"
import { type RefObject, useState } from "react"

import type { CommandDialogEntry } from "./command-dialog.tsx"
import { offeredTree } from "./hidden-files.ts"
import { serializeInternetShortcut } from "./internet-shortcut.ts"
import type { SidebarActions } from "./vault-sidebar.tsx"

/** Saving a web page as a shortcut file, in a folder the user picks. */
export function useWebShortcut({
  client,
  sidebarActions,
  setNotice,
}: {
  client: Client | undefined
  sidebarActions: RefObject<SidebarActions | undefined>
  setNotice: (notice: string | undefined) => void
}) {
  // The page to save, and the folders to pick from once they are read.
  const [shortcut, setShortcut] = useState<{
    url: string
    folders?: CommandDialogEntry[]
  }>()

  function chooseShortcutFolder(url: string) {
    if (!client) return
    const request = { url }
    setShortcut(request)
    setNotice(undefined)
    void offeredTree(client).then(
      (tree) => {
        const folders: CommandDialogEntry[] = []
        function addFolder(node: TreeNode) {
          if (node.kind !== "folder" || node.clone) return
          folders.push({ id: node.path, label: node.path || "Vault root" })
          node.children.forEach(addFolder)
        }
        addFolder(tree)
        setShortcut((current) =>
          current === request ? { url, folders } : current,
        )
      },
      (cause: unknown) => {
        setShortcut((current) => (current === request ? undefined : current))
        setNotice(`The vault folders could not be read: ${String(cause)}`)
      },
    )
  }

  async function saveShortcut(folder: string, url: string) {
    setShortcut(undefined)
    if (!client) return
    const contents = serializeInternetShortcut(url)
    if (!contents) return
    const host = new URL(url).hostname
      .replace(/[^a-z0-9.-]/gi, "_")
      .slice(0, 120)
    const stem = `Web page - ${host}`
    try {
      for (let attempt = 1; attempt <= 100; attempt++) {
        const suffix = attempt === 1 ? "" : ` ${attempt}`
        try {
          await client.createFile(folder, `${stem}${suffix}.url`, contents)
        } catch (cause) {
          if (cause instanceof ClientError && cause.code === "AlreadyExists") {
            continue
          }
          throw cause
        }
        await sidebarActions.current?.refreshTree()
        return
      }
      setNotice("No available filename for the web shortcut")
    } catch (cause) {
      setNotice(`The web shortcut could not be saved: ${String(cause)}`)
    }
  }

  return {
    shortcut,
    chooseShortcutFolder,
    saveShortcut,
    dropShortcut: () => setShortcut(undefined),
  }
}
