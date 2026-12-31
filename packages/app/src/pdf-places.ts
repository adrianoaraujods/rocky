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

/**
 * Where each open PDF was left, by path: its tab is only there while it shows.
 * Also takes the user to a page of a PDF, now or once its tab has it, and has
 * the PDFs on screen for the Outline tool.
 */
export class PdfPlaces {
  private kept = new Map<string, KeptPdf>()
  private readonly shown = new Map<string, (page: number) => void>()
  private pending: { path: string; page: number; opened: boolean } | undefined

  private readonly onScreen = new Map<string, ShownPdf>()
  private readonly listeners = new Set<() => void>()

  /** The PDF at `path`, while a tab shows it and has read it. */
  shownAt(path: string): ShownPdf | undefined {
    return this.onScreen.get(path)
  }

  /** Calls `changed` when a PDF comes on screen, changes or goes. */
  onShownChange(changed: () => void): () => void {
    this.listeners.add(changed)
    return () => this.listeners.delete(changed)
  }

  /** A tab shows `pdf` at `path` from now until the returned call. */
  show(path: string, pdf: ShownPdf): () => void {
    this.onScreen.set(path, pdf)
    for (const changed of this.listeners) changed()
    return () => {
      if (this.onScreen.get(path) !== pdf) return
      this.onScreen.delete(path)
      for (const changed of this.listeners) changed()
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

  /** A tab shows the PDF at `path` from now until the returned call. */
  register(path: string, goTo: (page: number) => void): () => void {
    this.shown.set(path, goTo)
    if (this.pending?.path === path) {
      const { page } = this.pending
      this.pending = undefined
      goTo(page)
    }
    return () => {
      if (this.shown.get(path) === goTo) this.shown.delete(path)
    }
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
    const goTo = this.shown.get(path)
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
  }, [places, layout])
  return places
}
