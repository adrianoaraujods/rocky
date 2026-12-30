import { createContext, useEffect, useState } from "react"

import { type LayoutState, layoutPanels } from "./layout.ts"
import { mapRenamedPath } from "./paths.ts"
import type { PdfPlace } from "./pdf-column.ts"

/**
 * How big the pages are drawn: a set zoom; as wide as the panel, whatever its
 * width becomes (`width`); or their own size unless the panel is narrower
 * (`shrink`), as a PDF opens.
 */
export type PdfScale = number | "width" | "shrink"

/** What a PDF's tab showed last. */
export type KeptPdf = { place: PdfPlace; scale: PdfScale }

/**
 * Where each open PDF was left, by path: its tab is only there while it shows.
 * Also takes the user to a page of a PDF, now or once its tab has it.
 */
export class PdfPlaces {
  private kept = new Map<string, KeptPdf>()
  private readonly shown = new Map<string, (page: number) => void>()
  private pending: { path: string; page: number; opened: boolean } | undefined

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
