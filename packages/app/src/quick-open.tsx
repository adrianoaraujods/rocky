import type { Client, TreeNode } from "@rocky/client"

import { useMemo } from "react"

import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"
import { noteNameOf } from "./layout.ts"

/** A note offered by quick open, with every display name it can be found by. */
export type QuickOpenNote = {
  path: string
  name: string
  title: string | null
  aliases: string[]
}

/** The notes quick open lists. */
export type QuickOpenList = {
  notes: QuickOpenNote[]
  /** Whether their titles and aliases are still to come. */
  loading: boolean
}

/**
 * Gives `show` the vault's notes, with every name each can be found by. While
 * the notes of a vault just opened are still being read, it is given them by
 * name and path first, from the tree.
 */
export async function loadQuickOpenNotes(
  client: Pick<Client, "listNotes" | "tree">,
  show: (list: QuickOpenList) => void,
): Promise<void> {
  let settled = false
  // Asked for first: calls are answered in order, so the tree is only ahead of
  // the notes when they have to wait.
  const listing = client.listNotes()
  client.tree().then(
    (tree) => {
      if (!settled) show({ notes: notesOf(tree), loading: true })
    },
    // The notes say what is wrong, if anything is.
    () => {},
  )
  try {
    const notes = await listing
    show({
      notes: notes.map((note) => ({ ...note, name: noteNameOf(note.path) })),
      loading: false,
    })
  } finally {
    settled = true
  }
}

/** The notes of `tree`, each once and in the order the vault lists them. */
function notesOf(tree: TreeNode): QuickOpenNote[] {
  const paths: string[] = []
  function walk(node: TreeNode): void {
    if (node.folderNote) paths.push(node.folderNote)
    if (node.kind === "note" && !node.clone) paths.push(node.path)
    for (const child of node.children) walk(child)
  }
  walk(tree)
  return paths
    .toSorted((a, b) => (a < b ? -1 : 1))
    .map((path) => ({ path, name: noteNameOf(path), title: null, aliases: [] }))
}

export type QuickOpenDialogProps = {
  /** `undefined` until there is anything to list. */
  list: QuickOpenList | undefined
  onOpenChange: (open: boolean) => void
  onPick: (path: string) => void
}

/** Quick open: notes filtered by note name, title, alias or vault path. */
export function QuickOpenDialog({
  list,
  onOpenChange,
  onPick,
}: QuickOpenDialogProps) {
  const entries = useMemo(() => list?.notes.map(entryOf), [list])
  return (
    <CommandDialog
      open
      title="Quick open"
      inputLabel="Filter notes"
      entries={entries}
      loading={list?.loading ?? true}
      loadingMessage={list ? "Loading titles and aliases…" : "Loading notes…"}
      emptyMessage="No notes match"
      emptyHint="Notes are found by name, title, alias or path."
      onOpenChange={onOpenChange}
      onPick={(entry) => onPick(entry.id)}
    />
  )
}

function entryOf(note: QuickOpenNote): CommandDialogEntry {
  return {
    id: note.path,
    label: note.title ?? note.name,
    keywords: [note.name, note.path, ...note.aliases],
    detail: [
      note.title ? note.name : null,
      note.aliases.length > 0 ? note.aliases.join(", ") : null,
      note.path,
    ]
      .filter(Boolean)
      .join(" · "),
  }
}
