import type { Client } from "@rocky/client"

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

/** The vault's notes, with every name each can be found by. */
export async function loadQuickOpenNotes(
  client: Pick<Client, "listNotes">,
): Promise<QuickOpenNote[]> {
  const notes = await client.listNotes()
  return notes.map((note) => ({ ...note, name: noteNameOf(note.path) }))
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
  const entries = useMemo(() => notes?.map(entryOf), [notes])
  return (
    <CommandDialog
      open
      title="Quick open"
      inputLabel="Filter notes"
      entries={entries}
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
