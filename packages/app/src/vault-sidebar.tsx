import {
  type Client,
  type TreeNode,
  type VaultRef,
  vaultName,
} from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { FileIcon, FileTextIcon, FolderIcon } from "lucide-react"
import { useState } from "react"

import sampleNote from "./sample-note.typ?raw"
import { VaultPicker } from "./vault-picker.tsx"

/** A note opened from the vault, with its text as it was read. */
export type OpenedNote = { path: string; name: string; text: string }

export type VaultSidebarProps = {
  client: Client
  /** Asks the user for a vault to open (see `VaultPicker`). */
  pickVault?: () => Promise<VaultRef | undefined>
  /** Opens a note, or closes the open one (undefined). */
  onOpenNote: (note: OpenedNote | undefined) => void
}

/** The open vault's folder tree, or a way to open a vault. */
export function VaultSidebar({
  client,
  pickVault,
  onOpenNote,
}: VaultSidebarProps) {
  const [vault, setVault] = useState<{ ref: VaultRef; tree: TreeNode }>()
  const [error, setError] = useState<string>()

  async function openVault(ref: VaultRef) {
    try {
      await client.openVault(ref)
      let opened = await client.tree()
      if (opened.children.length === 0 && ref.kind === "browser") {
        // A new browser vault starts with a note to try the editor on.
        // Folders on the device are left as they are.
        await client.writeNote("Welcome.typ", sampleNote)
        opened = await client.tree()
      }
      setVault({ ref, tree: opened })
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
      {vault ? (
        <>
          <div className="flex items-center justify-between gap-2 px-2 pb-1">
            <h2 className="truncate font-medium">{vaultName(vault.ref)}</h2>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                // Closing the note saves it into this vault while it is
                // still the open one.
                onOpenNote(undefined)
                setVault(undefined)
                setError(undefined)
              }}
            >
              Switch vault
            </Button>
          </div>
          <TreeList nodes={vault.tree.children} onOpenNote={openNote} />
        </>
      ) : (
        <VaultPicker
          client={client}
          pickVault={pickVault}
          onOpen={(ref) => void openVault(ref)}
          onError={setError}
        />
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
