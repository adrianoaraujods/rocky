import type { TreeNode } from "@rocky/client"
import { FolderIcon } from "lucide-react"
import { useMemo } from "react"

import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"
import { isHidden } from "./hidden-files.ts"

export type FolderDialogProps = {
  title: string
  /** The accessible name of the filter. */
  inputLabel: string
  /** The whole vault's tree, whose root goes by `vaultName`. */
  tree: TreeNode
  vaultName: string
  /** Whether hidden folders are listed. */
  showHidden: boolean
  /** Whether the folder at this path ("" is the vault root) can be picked. */
  offers: (folder: string) => boolean
  /** Said when there is no folder to pick at all. */
  noneMessage: string
  /** Where the focus goes as it closes; by default, back where it was. */
  finalFocus?: () => HTMLElement | true
  onClose: () => void
  onPick: (folder: string) => void
}

/** Asks for a folder of the vault, found by name or path as in quick open. */
export function FolderDialog({
  title,
  inputLabel,
  tree,
  vaultName,
  showHidden,
  offers,
  noneMessage,
  finalFocus,
  onClose,
  onPick,
}: FolderDialogProps) {
  const folders = useMemo(
    () => folderEntries(tree, vaultName, showHidden),
    [tree, vaultName, showHidden],
  )
  const entries = useMemo(
    () => folders.filter(({ id }) => offers(id)),
    [folders, offers],
  )
  return (
    <CommandDialog
      open
      title={title}
      inputLabel={inputLabel}
      placeholder="Filter folders…"
      entries={entries}
      emptyMessage={entries.length > 0 ? "No folders match" : noneMessage}
      emptyHint={
        entries.length > 0 ? "Folders are found by name or path." : undefined
      }
      finalFocus={finalFocus}
      onOpenChange={(open) => !open && onClose()}
      onPick={(entry) => onPick(entry.id)}
    />
  )
}

/** The folders of `tree`, each before those in it. */
function folderEntries(
  tree: TreeNode,
  vaultName: string,
  showHidden: boolean,
): CommandDialogEntry[] {
  const icon = (
    <FolderIcon className="text-muted-foreground size-4 shrink-0" aria-hidden />
  )
  const entries: CommandDialogEntry[] = []
  function add(node: TreeNode) {
    if (node.kind !== "folder" || node.clone) return
    if (!showHidden && isHidden(node.path)) return
    entries.push({
      id: node.path,
      label: node.path ? node.name : vaultName,
      keywords: node.title ? [node.title] : undefined,
      detail: node.title
        ? `${node.title}, ${node.path}`
        : node.path || "Top level",
      icon,
    })
    node.children.forEach(add)
  }
  add(tree)
  return entries
}
