import type { TreeNode } from "@rocky/client"
import type { AppDialogProps } from "@rocky/ui/components/dialog"
import { useMemo } from "react"

import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"
import { isHidden } from "./hidden-files.ts"
import { NodeIcon } from "./tree-view.tsx"
import { displayName } from "./use-vault-sidebar.ts"

/** What can be asked for, and how the dialog says that. */
const ASKED = {
  folder: {
    lists: ({ kind }: TreeNode) => kind === "folder",
    all: "folders",
    found: "Folders",
  },
  /** What can have files in it: a note, once it is a folder note (ADR-0025). */
  place: {
    lists: ({ kind }: TreeNode) => kind !== "file",
    all: "folders and notes",
    found: "Folders and notes",
  },
  entry: {
    lists: () => true,
    all: "files and folders",
    found: "Files and folders",
  },
} as const

export type FolderDialogProps = {
  title: string
  /** The accessible name of the filter. */
  inputLabel: string
  /** The whole vault's tree, whose root goes by `vaultName`. */
  tree: TreeNode
  vaultName: string
  /** Whether hidden folders are listed. */
  showHidden: boolean
  /** What it asks for; a folder by default. */
  asks?: keyof typeof ASKED
  /** Whether what is at this path ("" is the vault root) can be picked. */
  offers: (path: string, node: TreeNode) => boolean
  /** Said when there is nothing to pick at all. */
  noneMessage: string
  /** Where the focus goes as it closes; by default, back where it was. */
  finalFocus?: AppDialogProps["finalFocus"]
  onClose: () => void
  onPick: (path: string) => void
}

/** Asks for a folder of the vault, or a file, found by name or path as in quick open. */
export function FolderDialog({
  title,
  inputLabel,
  tree,
  vaultName,
  showHidden,
  asks = "folder",
  offers,
  noneMessage,
  finalFocus,
  onClose,
  onPick,
}: FolderDialogProps) {
  const asked = ASKED[asks]
  const nodes = useMemo(
    () => homesIn(tree, showHidden).filter(asked.lists),
    [tree, showHidden, asked],
  )
  const entries = useMemo(
    () =>
      nodes
        .filter((node) => offers(node.path, node))
        .map((node) => entryOf(node, vaultName)),
    [nodes, offers, vaultName],
  )
  return (
    <CommandDialog
      open
      title={title}
      inputLabel={inputLabel}
      placeholder={`Filter ${asked.all}…`}
      entries={entries}
      emptyMessage={entries.length > 0 ? `No ${asked.all} match` : noneMessage}
      emptyHint={
        entries.length > 0
          ? `${asked.found} are found by name or path.`
          : undefined
      }
      finalFocus={finalFocus}
      onOpenChange={(open) => !open && onClose()}
      onPick={(entry) => onPick(entry.id)}
    />
  )
}

/** The files and folders of `tree`, each folder before what is in it. */
function homesIn(tree: TreeNode, showHidden: boolean): TreeNode[] {
  const nodes: TreeNode[] = []
  function add(node: TreeNode) {
    if (node.clone || (!showHidden && isHidden(node.path))) return
    nodes.push(node)
    node.children.forEach(add)
  }
  add(tree)
  return nodes
}

function entryOf(node: TreeNode, vaultName: string): CommandDialogEntry {
  return {
    id: node.path,
    label: node.path ? displayName(node) : vaultName,
    keywords: node.title ? [node.title] : undefined,
    detail: node.title
      ? `${node.title}, ${node.path}`
      : node.path || "Top level",
    icon: <NodeIcon node={node} />,
  }
}
