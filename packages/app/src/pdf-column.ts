/**
 * Where the pages of a PDF are in the column they scroll in, one under the
 * other. All in CSS pixels, from the column's top left corner.
 */

/** The room around the column and between its pages. */
export const PAGE_GAP = 16

export type PageSize = { width: number; height: number }

export type PdfColumn = {
  zoom: number
  /** With the room around it; a wider view centres the pages. */
  width: number
  height: number
  pages: readonly (PageSize & { top: number })[]
}

/** A point of the document, which stays the same at every zoom. */
export type PdfPlace = {
  /** 1-based. */
  page: number
  /** How far down the page, from 0 to 1. */
  part: number
  /** Pixels above the page or below it, for a point between two pages. */
  past: number
  /** How far right of the middle, in pixels at zoom 1. */
  across: number
}

type Point = { x: number; y: number }

export function layOutPages(
  sizes: readonly PageSize[],
  zoom: number,
): PdfColumn {
  let top = PAGE_GAP
  let widest = 0
  // Whole pixels, so that no page is drawn between two of the screen's.
  const pages = sizes.map((size) => {
    const page = {
      top,
      width: Math.floor(size.width * zoom),
      height: Math.floor(size.height * zoom),
    }
    top += page.height + PAGE_GAP
    widest = Math.max(widest, page.width)
    return page
  })
  return { zoom, width: widest + PAGE_GAP * 2, height: top, pages }
}

/** The middle of the pages, in a view `viewWidth` wide. */
const middleOf = (column: PdfColumn, viewWidth: number) =>
  Math.max(column.width, viewWidth) / 2

export function placeAt(
  column: PdfColumn,
  { x, y }: Point,
  viewWidth: number,
): PdfPlace {
  const index = Math.max(
    column.pages.findLastIndex(({ top }) => top <= y),
    0,
  )
  const { top, height } = column.pages[index]
  const down = y - top
  const within = Math.min(Math.max(down, 0), height)
  return {
    page: index + 1,
    part: height > 0 ? within / height : 0,
    past: down - within,
    across: (x - middleOf(column, viewWidth)) / column.zoom,
  }
}

/** Where a place is; the last page's for a page that is no longer there. */
export function pointOf(
  column: PdfColumn,
  { page, part, past, across }: PdfPlace,
  viewWidth: number,
): Point {
  const { top, height } = column.pages[Math.min(page, column.pages.length) - 1]
  return {
    x: middleOf(column, viewWidth) + across * column.zoom,
    y: top + part * height + past,
  }
}

/** The page that fills most of the view, the first of two that fill as much. */
export function mostShown(
  column: PdfColumn,
  viewTop: number,
  viewHeight: number,
): number {
  let most = -Infinity
  let page = 1
  column.pages.forEach(({ top, height }, index) => {
    const shown =
      Math.min(top + height, viewTop + viewHeight) - Math.max(top, viewTop)
    if (shown > most) {
      most = shown
      page = index + 1
    }
  })
  return page
}

/** The first and last page in the view or within its height of it. */
export function pagesNear(
  column: PdfColumn,
  viewTop: number,
  viewHeight: number,
): { first: number; last: number } {
  const from = viewTop - viewHeight
  const to = viewTop + viewHeight * 2
  const { pages } = column
  const first = pages.findIndex(({ top, height }) => top + height > from)
  const last = pages.findLastIndex(({ top }) => top < to)
  return { first: first === -1 ? pages.length : first + 1, last: last + 1 }
}
