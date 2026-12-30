// Added by Rocky (not from Typbase).
//
// The backlinks tool (issue #65, extended by #68): the notes and the cells of
// spreadsheets that link to the focused note, and the notes using it, listed in
// the sidebar; picking one opens it, as following a link does.

import type { Client, SheetBacklink } from "@rocky/client"
import { writeCellPlace } from "@rocky/spreadsheet-frame/sheet-range"
import { useEffect, useId, useState } from "react"

import { noteNameOf } from "./layout.ts"
import { opensOnClick } from "./new-tab-click.ts"
import {
  FileLabel,
  fileNameOf,
  noteLabels,
  ToolError,
  ToolMessage,
  ToolPanel,
  ToolRow,
  ToolWaiting,
} from "./tool-panel.tsx"
import { useHeldWhilePressed } from "./use-pressed.ts"

export type BacklinksPanelProps = {
  client: Client
  /** The focused note's vault path, "" when no note is open. */
  path: string
  /** Whether this tool is the one showing: it reads only while it is. */
  active: boolean
  /** Changes when the vault's content does, to read again. */
  revision?: number
  /** Opens the note at `path`, as following a link to it does. */
  onOpen: (path: string, newTab: boolean) => void
  /** Opens the spreadsheet at `path` at `place`, a sheet range. */
  onOpenPlace: (path: string, place: string, newTab: boolean) => void
}

/** How many cells are listed: a sheet may have a link in every row. */
const CELLS_SHOWN = 200

/** What was read, and for which note. */
type Read = { path: string } & (
  | { backlinks: string[]; cells: SheetBacklink[]; usedBy: string[] }
  | { error: string }
)

/**
 * The notes that link to the focused note and the notes using it, each by
 * its name; picking one opens it. Reads again whenever the tool becomes the
 * showing one, the focused note changes or a note is saved, so it never lists
 * a stale set.
 */
export function BacklinksPanel({
  client,
  path,
  active,
  revision = 0,
  onOpen,
  onOpenPlace,
}: BacklinksPanelProps) {
  const [read, setRead] = useState<Read>()
  const held = useHeldWhilePressed(read)

  useEffect(() => {
    if (!active || !path) return
    let stale = false
    Promise.all([
      client.backlinks(path),
      client.sheetBacklinks(path),
      client.usedBy(path),
    ]).then(
      ([backlinks, cells, usedBy]) => {
        if (!stale) setRead({ path, backlinks, cells, usedBy })
      },
      (cause: unknown) => {
        if (!stale)
          setRead({
            path,
            error: `The links could not be read: ${String(cause)}`,
          })
      },
    )
    return () => {
      stale = true
    }
    // A new revision means the vault changed, so what was read may be old.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [client, active, path, revision])

  // Another note's links are never shown as this one's.
  const own = held?.path === path ? held : undefined

  return (
    <ToolPanel
      label="Backlinks"
      busy={Boolean(path) && !own}
      subject={path && noteNameOf(path)}
    >
      {!path ? (
        <ToolMessage>Open a note to see the notes that link to it.</ToolMessage>
      ) : !own ? (
        <ToolWaiting>Reading…</ToolWaiting>
      ) : "error" in own ? (
        <ToolError>{own.error}</ToolError>
      ) : (
        // Side by side when there is room, as in a short, wide panel.
        <div className="grid gap-2 @2xl:grid-cols-2">
          <Notes
            title="Links here"
            paths={own.backlinks}
            cells={own.cells}
            empty="No notes link here."
            hint="Notes and cells of spreadsheets with a link to this one are listed here."
            onOpen={onOpen}
            onOpenPlace={onOpenPlace}
          />
          <Notes
            title="Used by"
            paths={own.usedBy}
            empty="No notes use this note."
            hint="Notes that import or include this one are listed here."
            onOpen={onOpen}
          />
        </div>
      )}
    </ToolPanel>
  )
}

/** One kind of relationship, and the notes and cells that have it. */
function Notes({
  title,
  paths,
  cells = [],
  empty,
  hint,
  onOpen,
  onOpenPlace,
}: {
  title: string
  paths: string[]
  cells?: SheetBacklink[]
  empty: string
  hint: string
  onOpen: BacklinksPanelProps["onOpen"]
  onOpenPlace?: BacklinksPanelProps["onOpenPlace"]
}) {
  const id = useId()
  const label = noteLabels(paths)
  const total = paths.length + cells.length
  const more = cells.length - CELLS_SHOWN
  return (
    <div className="min-w-0">
      <div className="text-muted-foreground flex items-baseline gap-2 px-2 py-1 text-xs">
        <h2 id={id} className="font-medium">
          {title}
        </h2>
        {total > 0 && <span className="tabular-nums">{total}</span>}
      </div>
      {total === 0 ? (
        <ToolMessage hint={hint}>{empty}</ToolMessage>
      ) : (
        <ul aria-labelledby={id}>
          {paths.map((entry) => (
            <li key={entry}>
              <ToolRow
                title={entry}
                {...opensOnClick((newTab) => onOpen(entry, newTab))}
              >
                <FileLabel path={entry} name={label(entry)} />
              </ToolRow>
            </li>
          ))}
          {cells.slice(0, CELLS_SHOWN).map(({ path, sheet, cell }, index) => {
            const shown = sheet === null ? cell : `${sheet} ${cell}`
            const place = writeCellPlace(sheet, cell)
            return (
              <li key={index}>
                <ToolRow
                  title={`${path}: ${shown}`}
                  {...opensOnClick((newTab) =>
                    onOpenPlace?.(path, place, newTab),
                  )}
                >
                  <FileLabel
                    path={path}
                    file
                    name={fileNameOf(path)}
                    detail={shown}
                  />
                </ToolRow>
              </li>
            )
          })}
          {more > 0 && (
            <li className="text-muted-foreground px-2 py-1 text-xs">
              {`And ${more} more ${more === 1 ? "cell" : "cells"}`}
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
