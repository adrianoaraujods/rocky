// Added by Rocky (not from Typbase).
//
// The table-of-contents tool (issue #65): the focused note's headings,
// listed in the sidebar; picking one moves the editor's caret to it.

import type { Client, Heading } from "@rocky/client"
import { useEffect, useRef, useState } from "react"

import { currentHeading, headingDepths, headingLevel } from "./headings.ts"
import { noteNameOf } from "./layout.ts"
import { isDrawingPath, isMarkdownPath } from "./paths.ts"
import {
  count,
  ToolError,
  ToolMessage,
  ToolPanel,
  ToolRow,
  ToolWaiting,
} from "./tool-panel.tsx"
import { useHeldWhilePressed } from "./use-pressed.ts"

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

/** What was read, and for which note. */
type Read = { path: string } & (
  | { headings: Heading[]; depths: number[] }
  | { error: string }
)

const INDENT = ["pl-2", "pl-5", "pl-8", "pl-11", "pl-14", "pl-17"] as const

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
  const [read, setRead] = useState<Read>()
  const held = useHeldWhilePressed(read)
  const [caret, setCaret] = useState<number>()
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!active || !path) return
    let stale = false
    Promise.all([
      client.noteHeadings(path),
      // Only the nesting needs the text; without it the list is flat.
      client.readNote(path).catch(() => ""),
    ]).then(
      ([headings, text]) => {
        if (stale) return
        const depths = headingDepths(
          headings.map(({ offset }) => headingLevel(text, offset)),
        )
        setRead({ path, headings, depths })
      },
      (cause: unknown) => {
        if (!stale)
          setRead({
            path,
            error: `The headings could not be read: ${String(cause)}`,
          })
      },
    )
    return () => {
      stale = true
    }
    // A new revision means the vault changed, so what was read may be old.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [client, active, path, revision])

  // Another note's headings are never shown as this one's.
  const own = held?.path === path ? held : undefined
  const headings = own && "headings" in own ? own.headings : undefined

  // The editor moves the page's selection with its caret.
  useEffect(() => {
    if (!active || !headings || !getCaret) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setCaret(getCaret()))
    }
    update()
    document.addEventListener("selectionchange", update)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("selectionchange", update)
    }
  }, [active, headings, getCaret])

  const current = headings ? currentHeading(headings, caret) : -1

  // Scrolls this list only: scrollIntoView would move the page as well.
  useEffect(() => {
    const row = list.current?.children[current]
    const scroller = row?.closest("[data-tool-scroll]")
    if (!row || !scroller) return
    const box = row.getBoundingClientRect()
    const view = scroller.getBoundingClientRect()
    if (box.top < view.top) scroller.scrollTop -= view.top - box.top
    else if (box.bottom > view.bottom)
      scroller.scrollTop += box.bottom - view.bottom
  }, [current])

  return (
    <ToolPanel
      label="Contents"
      busy={Boolean(path) && !own}
      subject={path && noteNameOf(path)}
      detail={headings?.length ? count(headings.length, "heading") : undefined}
    >
      {!path ? (
        <ToolMessage>Open a note to see its headings.</ToolMessage>
      ) : !own ? (
        <ToolWaiting>Reading…</ToolWaiting>
      ) : "error" in own ? (
        <ToolError>{own.error}</ToolError>
      ) : own.headings.length === 0 ? (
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
      ) : (
        <ul ref={list} aria-label="Headings">
          {own.headings.map((heading, index) => (
            <li key={`${heading.offset}:${heading.text}`}>
              <ToolRow
                title={heading.label ?? heading.text}
                aria-current={index === current ? "location" : undefined}
                onClick={() => onJump(heading.offset)}
                className={
                  INDENT[Math.min(own.depths[index], INDENT.length - 1)]
                }
              >
                <span className="block truncate">{heading.text}</span>
              </ToolRow>
            </li>
          ))}
        </ul>
      )}
    </ToolPanel>
  )
}
