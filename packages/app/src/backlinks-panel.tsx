// Added by Rocky (not from Typbase).
//
// The backlinks tool (issue #65): the notes that link to the focused note,
// listed in the sidebar; picking one opens it, as following a link does.

import type { Client } from "@rocky/client"
import { useEffect, useState } from "react"

import { noteNameOf } from "./layout.ts"

export type BacklinksPanelProps = {
  client: Client
  /** The focused note's vault path, "" when no note is open. */
  path: string
  /** Whether this tool is the one showing: it reads only while it is. */
  active: boolean
  /** Opens the note at `path`, as following a link to it does. */
  onOpen: (path: string) => void
}

/**
 * The notes that link to the focused note, each by its name; picking one
 * opens it. Reads again whenever the tool becomes the showing one or the
 * focused note changes, so it never lists a stale set.
 */
export function BacklinksPanel({
  client,
  path,
  active,
  onOpen,
}: BacklinksPanelProps) {
  const [backlinks, setBacklinks] = useState<string[]>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!active || !path) return
    let stale = false
    client.backlinks(path).then(
      (found) => {
        if (stale) return
        setBacklinks(found)
        setError(undefined)
      },
      (cause: unknown) => {
        if (stale) return
        setBacklinks(undefined)
        setError(`The backlinks could not be read: ${String(cause)}`)
      },
    )
    return () => {
      stale = true
    }
  }, [client, active, path])

  return (
    <section
      aria-label="Backlinks"
      className="w-64 shrink-0 overflow-y-auto border-r p-2 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {!path && !error && (
        <p className="text-muted-foreground px-2 py-1">
          Open a note to see the notes that link to it.
        </p>
      )}
      {path && !error && backlinks === undefined && (
        <p className="text-muted-foreground px-2 py-1">Reading…</p>
      )}
      {path && !error && backlinks?.length === 0 && (
        <p className="text-muted-foreground px-2 py-1">No notes link here.</p>
      )}
      {path &&
        !error &&
        backlinks?.map((entry) => (
          <button
            key={entry}
            type="button"
            title={entry}
            onClick={() => onOpen(entry)}
            className="hover:bg-muted/50 block w-full truncate rounded-md px-2 py-1 text-left"
          >
            {noteNameOf(entry)}
          </button>
        ))}
    </section>
  )
}
