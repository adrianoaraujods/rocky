import { createContext, useEffect, useState } from "react"

import { type LayoutState, layoutPanels } from "./layout.ts"
import { mapRenamedPath } from "./paths.ts"
import type { PdfPlace } from "./pdf-column.ts"
import type { PdfOutlineEntry } from "./pdf-document.ts"

/**
 * How big the pages are drawn: a set zoom; as wide as the panel, whatever its
 * width becomes (`width`); or their own size unless the panel is narrower
 * (`shrink`), as a PDF opens.
 */
export type PdfScale = number | "width" | "shrink"

/** What a PDF's tab showed last. */
export type KeptPdf = { place: PdfPlace; scale: PdfScale }

/** A place in a PDF to go to: `part` is how far down its page, from 0 to 1. */
export type PdfPoint = { page: number; part: number }

/** Where the user is in a PDF, and the point they were just taken to, if so. */
export type PdfPosition = PdfPoint & { wentTo?: PdfPoint }

/** A PDF on screen, for what is about it but outside its tab. */
export type ShownPdf = {
  /** Rejects when the PDF could not be opened. */
  outline(): Promise<PdfOutlineEntry[]>
  /** Undefined before its pages are there. */
  position(): PdfPosition | undefined
  /** Calls `changed` as the position does, until the returned call. */
  follow(changed: () => void): () => void
  goTo(point: PdfPoint): void
}

/** What a tab has of the PDF at `path`; two tabs may have the same one. */
type ByTab<T> = { path: string; tabId?: string; of: T }

/** Has `one` in `all` until the returned call. */
function addTo<T>(all: T[], one: T): () => void {
  all.push(one)
  return () => {
    const at = all.indexOf(one)
    if (at !== -1) all.splice(at, 1)
  }
}

/**
 * Where each open PDF was left, by path: its tab is only there while it shows.
 * Also takes the user to a page of a PDF, now or once its tab has it, and has
 * the PDFs on screen for the Outline tool.
 */
export class PdfPlaces {
  private kept = new Map<string, KeptPdf>()
  private readonly shown: ByTab<(page: number) => void>[] = []
  private pending: { path: string; page: number; opened: boolean } | undefined

  private readonly onScreen: ByTab<ShownPdf>[] = []
  private tabInUse: string | undefined
  private readonly listeners = new Set<() => void>()

  /** Of the tabs with the file at `path`, that in use, or else the newest one. */
  private best<T>(all: readonly ByTab<T>[], path: string): T | undefined {
    const there = all.filter((one) => one.path === path)
    const best = there.find(({ tabId }) => tabId === this.tabInUse)
    return (best ?? there.at(-1))?.of
  }

  /** The user is in the tab `tabId` now. */
  inUse(tabId: string | undefined) {
    if (this.tabInUse === tabId) return
    this.tabInUse = tabId
    this.tellChange()
  }

  private tellChange() {
    for (const changed of this.listeners) changed()
  }

  /** The PDF at `path`, while a tab shows it and has read it. */
  shownAt(path: string): ShownPdf | undefined {
    return this.best(this.onScreen, path)
  }

  /** Calls `changed` when a PDF comes on screen, changes or goes. */
  onShownChange(changed: () => void): () => void {
    this.listeners.add(changed)
    return () => this.listeners.delete(changed)
  }

  /** The tab `tabId` shows `pdf` at `path` from now until the returned call. */
  show(path: string, pdf: ShownPdf, tabId?: string): () => void {
    const remove = addTo(this.onScreen, { path, tabId, of: pdf })
    this.tellChange()
    return () => {
      remove()
      this.tellChange()
    }
  }

  keptAt(path: string): KeptPdf | undefined {
    return this.kept.get(path)
  }

  keep(path: string, kept: KeptPdf) {
    this.kept.set(path, kept)
  }

  /** Follows a rename or move, before the tabs do. */
  renamed(from: string, to: string) {
    this.kept = new Map(
      [...this.kept].map(([path, kept]) => [
        mapRenamedPath(path, from, to)?.path ?? path,
        kept,
      ]),
    )
  }

  /** Forgets the PDFs that no tab has. */
  keepOnly(paths: ReadonlySet<string>) {
    for (const path of this.kept.keys())
      if (!paths.has(path)) this.kept.delete(path)
    if (this.pending?.opened && !paths.has(this.pending.path))
      this.pending = undefined
  }

  /** The tab `tabId` shows the PDF at `path` from now until the returned call. */
  register(
    path: string,
    goTo: (page: number) => void,
    tabId?: string,
  ): () => void {
    const remove = addTo(this.shown, { path, tabId, of: goTo })
    if (this.pending?.path === path) {
      const { page } = this.pending
      this.pending = undefined
      goTo(page)
    }
    return remove
  }

  /** `open` tells whether a tab shows the file at `path` now. */
  async openAt(path: string, page: number, open: () => Promise<boolean>) {
    const jump = { path, page, opened: false }
    this.pending = jump
    const drop = () => {
      if (this.pending === jump) this.pending = undefined
    }
    try {
      if (!(await open())) return drop()
    } catch (cause) {
      drop()
      throw cause
    }
    // A tab that is there goes now, one that still reads the file as it registers.
    if (this.pending !== jump) return
    jump.opened = true
    const goTo = this.best(this.shown, path)
    if (!goTo) return
    drop()
    goTo(page)
  }
}

export const PdfPlacesContext = createContext<PdfPlaces | undefined>(undefined)

/** The places of the PDFs open in `layout`. */
export function usePdfPlaces(layout: LayoutState): PdfPlaces {
  const [places] = useState(() => new PdfPlaces())
  useEffect(() => {
    places.keepOnly(
      new Set(
        layoutPanels(layout).flatMap(({ tabs }) =>
          tabs.flatMap(({ content }) =>
            content.type === "plugin-file" ? [content.file.path] : [],
          ),
        ),
      ),
    )
    const { focusedPanelId } = layout
    places.inUse(
      layoutPanels(layout).find(({ id }) => id === focusedPanelId)?.activeTabId,
    )
  }, [places, layout])
  return places
}
