import type { Client, TreeNode } from "@rocky/client"

import { useMemo } from "react"

import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"
import { offeredTree } from "./hidden-files.ts"
import { noteNameOf } from "./layout.ts"
import { NoteIcon } from "./note-icons.tsx"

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
  /** Until they are read, the notes are known by name and path only. */
  titles: "loading" | "read" | "failed"
}

/**
 * Gives `show` the vault's notes, with every name each can be found by. With
 * `namesFirst`, for a vault whose notes may still be being read, it is given
 * them by name and path as soon as the tree says them.
 */
export async function loadQuickOpenNotes(
  client: Pick<Client, "listNotes" | "readSettings" | "tree">,
  show: (list: QuickOpenList) => void,
  namesFirst: boolean,
): Promise<void> {
  let settled = false
  // Asked for first: the web answers calls in order, so there the tree is only
  // ahead of the notes when they have to wait.
  const listing = client.listNotes()
  if (namesFirst)
    offeredTree(client).then(
      (tree) => {
        if (!settled) show({ notes: notesOf(tree), titles: "loading" })
      },
      // The notes say what is wrong, if anything is.
      () => {},
    )
  try {
    const notes = await listing
    show({
      notes: notes.map((note) => ({ ...note, name: noteNameOf(note.path) })),
      titles: "read",
    })
  } finally {
    settled = true
  }
}

/** The notes of `tree`, each once and in the order the vault lists them. */
function notesOf(tree: TreeNode): QuickOpenNote[] {
  const paths: string[] = []
  function walk(node: TreeNode): void {
    if (node.folderNote && !node.clone) paths.push(node.folderNote)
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
  /** `newTab` asks for a tab that stays. */
  onPick: (path: string, newTab: boolean) => void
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
      loading={!list || list.titles === "loading"}
      loadingMessage={list ? "Loading titles and aliases…" : "Loading notes…"}
      emptyMessage="No notes match"
      emptyHint={
        list?.titles === "failed"
          ? "Titles and aliases could not be read: notes are found by name or path."
          : "Notes are found by name, title, alias or path."
      }
      onOpenChange={onOpenChange}
      onPick={(entry, newTab) => onPick(entry.id, newTab)}
    />
  )
}

function entryOf(note: QuickOpenNote): CommandDialogEntry {
  return {
    id: note.path,
    label: note.title ?? note.name,
    icon: (
      <NoteIcon
        path={note.path}
        className="text-muted-foreground size-4 shrink-0"
      />
    ),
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
