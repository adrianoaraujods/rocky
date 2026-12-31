import { cn } from "@rocky/ui/lib/utils"
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"

import { ToolError, ToolPanel, ToolRow, ToolWaiting } from "./tool-panel.tsx"
import { useHeldWhilePressed } from "./use-pressed.ts"

/** One row of the Outline tool, whatever it is the outline of. */
export type OutlineEntry = {
  key: string
  text: string
  /** Shown on hover instead of the text. */
  hint?: string
  /** How many entries it is nested in. */
  depth: number
  /** Whether it leads nowhere, so that it cannot be picked. */
  disabled?: boolean
}

/** Tells which entry the user is at. */
export type OutlineMark<Entry> = {
  /** The entry's index, -1 for none. */
  current(entries: readonly Entry[]): number
  /** Calls `changed` when that may be another one, until the returned call. */
  follow(changed: () => void): () => void
}

const INDENT = ["pl-2", "pl-5", "pl-8", "pl-11", "pl-14", "pl-17"] as const

/**
 * What the Outline tool shows for one file: its entries, nested, with the one
 * the user is at marked and in view. A note (`toc-panel.tsx`) and a PDF
 * (`pdf-outline.tsx`) each say how theirs are read, marked and gone to.
 */
export function OutlinePanel<Entry extends OutlineEntry>({
  path,
  name,
  active,
  read,
  revision,
  mark,
  countOf,
  label,
  empty,
  onPick,
}: {
  /** The file's path: one's entries are never shown as another's. */
  path: string
  name: string
  /** Whether this tool is the one showing: it reads only while it is. */
  active: boolean
  /**
   * Reads the entries, again each time it is another function. Rejects with
   * what to tell the user. Undefined while they cannot be read yet.
   */
  read: (() => Promise<Entry[]>) | undefined
  /** Changes when what was read may be old, to read again. */
  revision?: number
  mark: OutlineMark<Entry> | undefined
  /** Says how many entries there are. */
  countOf: (amount: number) => string
  /** What the list is called. */
  label: string
  /** Shown when there are no entries. */
  empty: ReactNode
  onPick: (entry: Entry, event: MouseEvent<HTMLElement>) => void
}) {
  const [result, setResult] = useState<
    { path: string } & ({ entries: Entry[] } | { error: string })
  >()
  const held = useHeldWhilePressed(result)
  const [marked, setMarked] = useState<{ entries: Entry[]; index: number }>()
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!active || !read) return
    let stale = false
    read().then(
      (entries) => {
        if (!stale) setResult({ path, entries })
      },
      (cause: unknown) => {
        if (!stale)
          setResult({
            path,
            error: cause instanceof Error ? cause.message : String(cause),
          })
      },
    )
    return () => {
      stale = true
    }
    // A new revision means what was read may be old.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [active, path, read, revision])

  const own = held?.path === path ? held : undefined
  const entries = own && "entries" in own ? own.entries : undefined

  useEffect(() => {
    if (!active || !entries || !mark) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const index = mark.current(entries)
        setMarked((was) =>
          was?.entries === entries && was.index === index
            ? was
            : { entries, index },
        )
      })
    }
    update()
    const stop = mark.follow(update)
    return () => {
      cancelAnimationFrame(frame)
      stop()
    }
  }, [active, entries, mark])

  const current = marked && marked.entries === entries ? marked.index : -1

  // Scrolls this list only: scrollIntoView would move the page as well.
  useEffect(() => {
    if (!active) return
    const row = list.current?.children[current]
    const scroller = row?.closest("[data-tool-scroll]")
    if (!row || !scroller) return
    const box = row.getBoundingClientRect()
    const view = scroller.getBoundingClientRect()
    if (box.top < view.top) scroller.scrollTop -= view.top - box.top
    else if (box.bottom > view.bottom)
      scroller.scrollTop += box.bottom - view.bottom
  }, [active, current])

  return (
    <ToolPanel
      label="Outline"
      busy={!own}
      subject={name}
      detail={entries?.length ? countOf(entries.length) : undefined}
    >
      {!own ? (
        <ToolWaiting>Reading…</ToolWaiting>
      ) : "error" in own ? (
        <ToolError>{own.error}</ToolError>
      ) : own.entries.length === 0 ? (
        empty
      ) : (
        <ul ref={list} aria-label={label}>
          {own.entries.map((entry, index) => (
            <li key={entry.key}>
              <ToolRow
                title={entry.hint ?? entry.text}
                aria-current={index === current ? "location" : undefined}
                aria-disabled={entry.disabled || undefined}
                onClick={
                  entry.disabled ? undefined : (event) => onPick(entry, event)
                }
                className={cn(
                  INDENT[Math.min(entry.depth, INDENT.length - 1)],
                  entry.disabled &&
                    "text-muted-foreground cursor-default hover:bg-transparent active:bg-transparent",
                )}
              >
                <span className="block truncate">{entry.text}</span>
              </ToolRow>
            </li>
          ))}
        </ul>
      )}
    </ToolPanel>
  )
}
