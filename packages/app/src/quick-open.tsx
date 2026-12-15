import type { Client, TreeNode } from "@rocky/client"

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
 */
export async function loadQuickOpenNotes(
  client: QuickOpenClient,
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
  onOpenChange: (open: boolean) => void
  onPick: (path: string) => void
}

/** Quick open: notes filtered by note name, title, alias or vault path. */
export function QuickOpenDialog({
  notes,
  onOpenChange,
  onPick,
}: QuickOpenDialogProps) {
  const entries: CommandDialogEntry[] | undefined = notes?.map((note) => ({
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
  }))
  return (
    <CommandDialog
      open
      title="Quick open"
      inputLabel="Filter notes"
      entries={entries}
      loadingMessage="Loading notes…"
      emptyMessage="No notes match"
      onOpenChange={onOpenChange}
      onPick={(entry) => onPick(entry.id)}
    />
  )
}
