import { useCallback, useContext, useMemo, useSyncExternalStore } from "react"

import type { OpenedPluginFile } from "./layout.ts"
import { asksNewTab } from "./new-tab-click.ts"
import {
  type OutlineEntry,
  type OutlineMark,
  OutlinePanel,
} from "./outline-panel.tsx"
import type { PdfOutlineEntry, PdfTarget } from "./pdf-document.ts"
import { PdfPlacesContext, type PdfPosition } from "./pdf-places.ts"
import { messageOf } from "./tab-state.tsx"
import { ToolMessage } from "./tool-panel.tsx"

type Entry = OutlineEntry & { target?: PdfTarget }

const toEntry = (
  { title, depth, target }: PdfOutlineEntry,
  index: number,
): Entry => {
  const text = title.trim() || "Untitled"
  return {
    key: String(index),
    text,
    hint: target
      ? "url" in target
        ? `${text} (${target.url})`
        : undefined
      : `${text} (leads nowhere)`,
    depth,
    disabled: !target,
    target,
  }
}

/**
 * The entry the user is at: the last one at or above `position`; if none on
 * its page is, the first further down that page. -1 before the first entry.
 */
export function currentEntry(
  entries: readonly { target?: PdfTarget }[],
  { page, part }: PdfPosition,
): number {
  let above = -1
  let below = -1
  const placeOf = (index: number) => {
    const target = entries[index]?.target
    return target && "page" in target ? target : undefined
  }
  entries.forEach((_, index) => {
    const at = placeOf(index)
    if (!at || at.page > page) return
    if (at.page === page && at.part > part) {
      const first = placeOf(below)
      if (!first || at.part < first.part) below = index
      return
    }
    // An outline need not be in the order of the pages.
    const last = placeOf(above)
    if (
      !last ||
      at.page > last.page ||
      (at.page === last.page && at.part >= last.part)
    )
      above = index
  })
  return below !== -1 && placeOf(above)?.page !== page ? below : above
}

/**
 * The Outline tool for the focused PDF (issue #153): the outline the file has,
 * read through the tab that shows it.
 */
export function PdfOutline({
  file,
  active,
  onOpenWeb,
  onWent,
}: {
  file: OpenedPluginFile
  active: boolean
  /** Opens a web address; `system` when a key asked for the other browser. */
  onOpenWeb: (url: string, system: boolean) => void
  /** The PDF was scrolled to the entry picked. */
  onWent?: () => void
}) {
  const places = useContext(PdfPlacesContext)
  const shown = useSyncExternalStore(
    useCallback(
      (changed) => places?.onShownChange(changed) ?? (() => {}),
      [places],
    ),
    () => places?.shownAt(file.path),
  )

  const read = useMemo(
    () =>
      shown &&
      (async () => {
        try {
          return (await shown.outline()).map(toEntry)
        } catch (cause) {
          throw new Error(
            `The outline could not be read: ${messageOf(cause)}`,
            { cause },
          )
        }
      }),
    [shown],
  )
  const mark = useMemo<OutlineMark<Entry> | undefined>(
    () =>
      shown && {
        current(entries) {
          const position = shown.position()
          if (!position) return -1
          // The one picked, even if another leads to the very same place.
          const picked = entries.findIndex(
            ({ target }) => target && target === position.wentTo,
          )
          return picked === -1 ? currentEntry(entries, position) : picked
        },
        follow: (changed) => shown.follow(changed),
      },
    [shown],
  )

  return (
    <OutlinePanel
      path={file.path}
      name={file.name}
      active={active}
      read={read}
      mark={mark}
      countOf={(amount) => (amount === 1 ? "1 entry" : `${amount} entries`)}
      label="Entries"
      empty={<ToolMessage>This PDF has no outline.</ToolMessage>}
      onPick={({ target }, event) => {
        if (!target) return
        if ("url" in target) {
          onOpenWeb(target.url, asksNewTab(event) || event.shiftKey)
          return
        }
        shown?.goTo(target)
        onWent?.()
      }}
    />
  )
}
