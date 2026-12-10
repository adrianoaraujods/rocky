// Added by Rocky (not from Typbase).
//
// The table-of-contents tool (issue #65): the focused note's headings,
// listed in the sidebar; picking one moves the editor's caret to it.

import type { Client, Heading } from "@rocky/client"
import { useEffect, useState } from "react"

export type TocPanelProps = {
  client: Client
  /** The focused note's vault path, "" when no note is open. */
  path: string
  /** Whether this tool is the one showing: it reads only while it is. */
  active: boolean
  /** Moves the editor's caret to `offset`, a position in the note's text. */
  onJump: (offset: number) => void
}

/**
 * The focused note's headings, each by its text; picking one jumps to it.
 * Reads again whenever the tool becomes the showing one or the focused note
 * changes, so it never lists a stale set.
 */
export function TocPanel({ client, path, active, onJump }: TocPanelProps) {
  const [headings, setHeadings] = useState<Heading[]>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!active || !path) return
    let stale = false
    client.noteHeadings(path).then(
      (found) => {
        if (stale) return
        setHeadings(found)
        setError(undefined)
      },
      (cause: unknown) => {
        if (stale) return
        setHeadings(undefined)
        setError(`The headings could not be read: ${String(cause)}`)
      },
    )
    return () => {
      stale = true
    }
  }, [client, active, path])

  return (
    <section
      aria-label="Contents"
      className="w-64 shrink-0 overflow-y-auto border-r p-2 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {!path && !error && (
        <p className="text-muted-foreground px-2 py-1">
          Open a note to see its headings.
        </p>
      )}
      {path && !error && headings === undefined && (
        <p className="text-muted-foreground px-2 py-1">Reading…</p>
      )}
      {path && !error && headings?.length === 0 && (
        <p className="text-muted-foreground px-2 py-1">
          This note has no headings.
        </p>
      )}
      {path &&
        !error &&
        headings?.map((heading) => (
          <button
            key={`${heading.offset}:${heading.text}`}
            type="button"
            title={heading.label ?? heading.text}
            onClick={() => onJump(heading.offset)}
            className="hover:bg-muted/50 block w-full truncate rounded-md px-2 py-1 text-left"
          >
            {heading.text}
          </button>
        ))}
    </section>
  )
}
