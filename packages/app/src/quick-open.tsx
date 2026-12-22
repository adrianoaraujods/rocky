import type { Client, TreeNode } from "@rocky/client"

import { useMemo } from "react"

import { CommandDialog, type CommandDialogEntry } from "./command-dialog.tsx"
import { noteNameOf } from "./layout.ts"
import { isMarkdownPath } from "./paths.ts"

/** A note offered by quick open, with every display name it can be found by. */
export type QuickOpenNote = {
  path: string
  name: string
  title: string | null
  aliases: string[]
}

/** The client calls quick open needs; the full `Client` satisfies this seam. */
export type QuickOpenClient = Pick<
  Client,
  "tree" | "readNote" | "readProperties"
>

/**
 * Loads the vault's notes and their display metadata through the public client.
 * Folder notes are included and clone positions are de-duplicated by real path.
 * `onNames` gets the notes as soon as the tree is read, with names only: titles
 * and aliases take reading every note, which is slow in a big vault.
 */
export async function loadQuickOpenNotes(
  client: QuickOpenClient,
  onNames?: (notes: QuickOpenNote[]) => void,
): Promise<QuickOpenNote[]> {
  const paths: string[] = []
  const seen = new Set<string>()
  function add(path: string) {
    if (!seen.has(path)) {
      seen.add(path)
      paths.push(path)
    }
  }
  function walk(node: TreeNode) {
    if (node.folderNote) add(node.folderNote)
    if (node.kind === "note") add(node.path)
    for (const child of node.children) walk(child)
  }
  walk(await client.tree())
  onNames?.(
    paths.map((path) => ({
      path,
      name: noteNameOf(path),
      title: null,
      aliases: [],
    })),
  )

  return Promise.all(
    paths.map(async (path) => {
      const properties = await client.readProperties(
        await client.readNote(path),
        isMarkdownPath(path),
      )
      const aliases = properties.properties.find(
        (property) => property.key === "aliases",
      )?.value
      return {
        path,
        name: noteNameOf(path),
        title: properties.title,
        aliases: Array.isArray(aliases)
          ? aliases.filter(
              (alias): alias is string => typeof alias === "string",
            )
          : [],
      }
    }),
  )
}

export type QuickOpenDialogProps = {
  notes: QuickOpenNote[] | undefined
  /** Titles and aliases are still being read. */
  loading?: boolean
  onOpenChange: (open: boolean) => void
  onPick: (path: string) => void
}

/** Quick open: notes filtered by note name, title, alias or vault path. */
export function QuickOpenDialog({
  notes,
  loading,
  onOpenChange,
  onPick,
}: QuickOpenDialogProps) {
  const entries = useMemo(() => notes?.map(entryOf), [notes])
  return (
    <CommandDialog
      open
      title="Quick open"
      inputLabel="Filter notes"
      entries={entries}
      loading={loading}
      loadingMessage="Loading notes…"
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
