import { history, historyField } from "@codemirror/commands"
import { EditorState, type Extension } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { createContext, use, useEffect, useState } from "react"

import type { KeptPdf } from "../pdf-places.ts"
import { readScrollAnchor, type ScrollAnchor } from "../scroll-anchor.ts"
import type { ViewMode } from "../view-mode.ts"

/** How a tab's content was left, as plain data for another window to go on. */
export type CarriedView = {
  mode?: ViewMode
  /** The editor's text, selection and undo history. */
  editor?: unknown
  anchor?: ScrollAnchor
  pdf?: KeptPdf
}

/**
 * How long a tab that came from another window has to show as it was there. An
 * editor can be made more than once as its tab opens.
 */
const ARRIVING_MS = 10_000

/** What the tabs that move between windows look like, by tab id. */
export class CarriedViews {
  private readonly readers = new Map<string, Set<() => CarriedView>>()
  private readonly arrived = new Map<string, CarriedView>()

  /** Has `read` tell of the content of a tab, until the returned call. */
  register(tabId: string, read: () => CarriedView): () => void {
    const readers = this.readers.get(tabId) ?? new Set()
    this.readers.set(tabId, readers.add(read))
    return () => void readers.delete(read)
  }

  /** How the tab looks now, as far as it is on screen. */
  read(tabId: string): CarriedView {
    const views = [...(this.readers.get(tabId) ?? [])].map((read) => read())
    return Object.assign({}, ...views) as CarriedView
  }

  /** The tab, which is about to open, looked like `view` elsewhere. */
  arrive(tabId: string, view: CarriedView) {
    this.arrived.set(tabId, view)
    setTimeout(() => {
      if (this.arrived.get(tabId) === view) this.arrived.delete(tabId)
    }, ARRIVING_MS)
  }

  /** How a tab that has just arrived looked. */
  arrivedAt(tabId: string): CarriedView | undefined {
    return this.arrived.get(tabId)
  }
}

/** The tab that what is drawn is in. */
export const CarriedViewContext = createContext<
  { tabId: string; views: CarriedViews } | undefined
>(undefined)

/** The mode a note opens in: `first`, or what it had in another window. */
export function useCarriedMode<Mode extends ViewMode>(
  modes: readonly Mode[],
  first: Mode,
) {
  const place = use(CarriedViewContext)
  const [mode, setMode] = useState<Mode>(() => {
    const carried = place && place.views.arrivedAt(place.tabId)?.mode
    return modes.find((one) => one === carried) ?? first
  })
  useEffect(
    () => place?.views.register(place.tabId, () => ({ mode })),
    [place, mode],
  )
  return [mode, setMode] as const
}

/** `view`, scrolled by `scroller`, as plain data. */
export function carriedEditor(
  view: EditorView,
  scroller: HTMLElement,
): CarriedView {
  return {
    editor: view.state.toJSON({ history: historyField }),
    anchor: readScrollAnchor(view, scroller),
  }
}

/**
 * What has an editor go on from `carried` with `text`: nothing when that is not
 * the text it had, for which its history was not made.
 */
export function goOn(
  carried: CarriedView | undefined,
  text: string,
): { extensions: Extension; selection?: EditorState["selection"] } {
  if (!carried?.editor) return { extensions: [] }
  try {
    const before = EditorState.fromJSON(
      carried.editor,
      { extensions: history() },
      { history: historyField },
    )
    if (!before.doc.eq(EditorState.create({ doc: text }).doc))
      return { extensions: [] }
    const { selection } = before
    const kept = before.field(historyField)
    return { selection, extensions: historyField.init(() => kept) }
  } catch (cause) {
    // The text is what counts, and it is read from the file.
    console.warn(`A tab lost its undo history: ${String(cause)}`)
    return { extensions: [] }
  }
}
