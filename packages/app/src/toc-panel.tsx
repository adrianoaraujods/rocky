// Added by Rocky (not from Typbase).
//
// The Outline tool (issue #65): the focused note's headings,
// listed in the sidebar; picking one moves the editor's caret to it.

import type { Client } from "@rocky/client"
import { useCallback, useMemo } from "react"

import { currentHeading, headingDepths, headingLevel } from "./headings.ts"
import { noteNameOf } from "./layout.ts"
import {
  type OutlineEntry,
  type OutlineMark,
  OutlinePanel,
} from "./outline-panel.tsx"
import { isDrawingPath, isMarkdownPath } from "./paths.ts"
import { count, ToolMessage, ToolPanel } from "./tool-panel.tsx"

export type TocPanelProps = {
  client: Client
  /** The focused note's vault path, "" when no note is open. */
  path: string
  /** Whether this tool is the one showing: it reads only while it is. */
  active: boolean
  /** Changes when the vault's content does, to read again. */
  revision?: number
  /** Where the caret is in the note's text, when its editor is open. */
  getCaret?: () => number | undefined
  /** Moves the editor's caret to `offset`, a position in the note's text. */
  onJump: (offset: number) => void
}

type HeadingEntry = OutlineEntry & { offset: number }

/**
 * The focused note's headings, nested as they are in the note, with the one
 * the caret is under marked; picking one jumps to it. Reads again whenever
 * the tool becomes the showing one, the focused note changes or a note is
 * saved, so it never lists a stale set.
 */
export function TocPanel({
  client,
  path,
  active,
  revision = 0,
  getCaret,
  onJump,
}: TocPanelProps) {
  const read = useCallback(async (): Promise<HeadingEntry[]> => {
    try {
      const [headings, text] = await Promise.all([
        client.noteHeadings(path),
        // Only the nesting needs the text; without it the list is flat.
        client.readNote(path).catch(() => ""),
      ])
      const depths = headingDepths(
        headings.map(({ offset }) => headingLevel(text, offset)),
      )
      return headings.map(({ text: title, label, offset }, index) => ({
        key: `${offset}:${title}`,
        text: title,
        hint: label ?? undefined,
        depth: depths[index],
        offset,
      }))
    } catch (cause) {
      throw new Error(`The headings could not be read: ${String(cause)}`, {
        cause,
      })
    }
  }, [client, path])

  const mark = useMemo<OutlineMark<HeadingEntry> | undefined>(
    () =>
      getCaret && {
        current: (entries) => currentHeading(entries, getCaret()),
        // The editor moves the page's selection with its caret.
        follow(changed) {
          document.addEventListener("selectionchange", changed)
          return () => document.removeEventListener("selectionchange", changed)
        },
      },
    [getCaret],
  )

  if (!path)
    return (
      <ToolPanel label="Outline">
        <ToolMessage>Open a note or a PDF to see its outline.</ToolMessage>
      </ToolPanel>
    )
  return (
    <OutlinePanel
      path={path}
      name={noteNameOf(path)}
      active={active}
      read={read}
      revision={revision}
      mark={mark}
      countOf={(amount) => count(amount, "heading")}
      label="Headings"
      empty={
        <ToolMessage
          hint={
            isDrawingPath(path)
              ? undefined
              : `Start a line with “${isMarkdownPath(path) ? "#" : "="}” and a space to add one.`
          }
        >
          {isDrawingPath(path)
            ? "A drawing has no headings."
            : "This note has no headings."}
        </ToolMessage>
      }
      onPick={({ offset }) => onJump(offset)}
    />
  )
}
