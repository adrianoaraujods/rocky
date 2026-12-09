import type { Client, TreeNode } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { FileIcon, FileTextIcon, FolderIcon } from "lucide-react"
import { useState } from "react"

import sampleNote from "./sample-note.typ?raw"

/** The browser vault this app opens (one per browser until recent vaults). */
const BROWSER_VAULT = "My vault"

/** A note opened from the vault, with its text as it was read. */
export type OpenedNote = { path: string; name: string; text: string }

export type VaultSidebarProps = {
  client: Client
  onOpenNote: (note: OpenedNote) => void
}

/** The open vault's folder tree, or a way to open a vault. */
export function VaultSidebar({ client, onOpenNote }: VaultSidebarProps) {
  const [tree, setTree] = useState<TreeNode>()
  const [error, setError] = useState<string>()

  async function openVault() {
    try {
      await client.openVault({ kind: "browser", name: BROWSER_VAULT })
      let opened = await client.tree()
      if (opened.children.length === 0) {
        // A new vault starts with a note to try the editor on.
        await client.writeNote("Welcome.typ", sampleNote)
        opened = await client.tree()
      }
      setTree(opened)
      setError(undefined)
    } catch (cause) {
      setError(`The vault could not be opened: ${String(cause)}`)
    }
  }

  async function openNote(node: TreeNode) {
    try {
      const text = await client.readNote(node.path)
      onOpenNote({ path: node.path, name: noteName(node), text })
    } catch (cause) {
      setError(`The note could not be opened: ${String(cause)}`)
    }
  }

  return (
    <nav
      aria-label="Vault"
      className="w-64 shrink-0 overflow-y-auto border-r p-2 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {tree ? (
        <TreeList nodes={tree.children} onOpenNote={openNote} />
      ) : (
        <Button variant="outline" className="w-full" onClick={openVault}>
          Open browser vault
        </Button>
      )}
    </nav>
  )
}

function noteName(node: TreeNode): string {
  return node.name.replace(/\.typ$/, "")
}

function TreeList({
  nodes,
  onOpenNote,
}: {
  nodes: TreeNode[]
  onOpenNote: (node: TreeNode) => void
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {nodes.map((node) => (
        <li key={node.path}>
          {node.kind === "folder" ? (
            <>
              <span className="text-muted-foreground flex items-center gap-2 px-2 py-1">
                <FolderIcon className="size-4" aria-hidden />
                {node.name}
              </span>
              {node.children.length > 0 && (
                <div className="pl-4">
                  <TreeList nodes={node.children} onOpenNote={onOpenNote} />
                </div>
              )}
            </>
          ) : node.kind === "note" ? (
            <button
              type="button"
              className="hover:bg-muted flex w-full items-center gap-2 rounded-md px-2 py-1 text-left"
              onClick={() => onOpenNote(node)}
            >
              <FileTextIcon className="size-4" aria-hidden />
              {noteName(node)}
            </button>
          ) : (
            <span className="text-muted-foreground flex items-center gap-2 px-2 py-1">
              <FileIcon className="size-4" aria-hidden />
              {node.name}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
