import { htmlOf } from "./page-printer.ts"

// What a page needs before WebKitGTK prints it well (ADR-0045).

/**
 * WebKitGTK leaves the links out of its PDFs. Each has a background here that
 * cannot be seen, whose colour is its number: `pdf_links.rs` finds these in the
 * PDF, and puts the links there. Gives the addresses, by number.
 */
export function markLinks(page: Document): string[] {
  const links = [...page.querySelectorAll<HTMLAnchorElement>("a[href]")]
  for (const [index, link] of links.entries()) {
    const number = [index >> 16, (index >> 8) & 255, index & 255].join(" ")
    link.style.backgroundColor = `rgb(${number} / 0.004)`
  }
  return links.map(({ href }) => href)
}

/**
 * In WebKitGTK's PDFs, a letter drawn by another glyph than its own cannot be
 * found or copied: the "fi" of a ligature, or a digit as wide as the others.
 */
export function keepText(page: Document): void {
  const style = page.createElement("style")
  style.textContent =
    "*, ::marker { font-variant: normal !important; font-variant-ligatures: none !important; font-feature-settings: normal !important }"
  page.head.append(style)
}

/** What A4 has between its margins, in the pixels WebKitGTK prints with. */
const PAPER_WIDTH = "602px"

/** A cell over several rows needs them in one table. */
const canSplit = (table: Element) => table.querySelector("[rowspan]") === null

/**
 * WebKit splits the rows of a table between two pages, whatever the styles say,
 * but not a block. So each row becomes a table of its own, with the widths that
 * the columns have when they are laid out together.
 */
export async function keepRowsWhole(page: Document): Promise<void> {
  const tables = [...page.querySelectorAll("table")]
  if (!tables.some(canSplit)) return
  const frame = document.createElement("iframe")
  frame.setAttribute("sandbox", "allow-same-origin")
  frame.ariaHidden = "true"
  frame.tabIndex = -1
  frame.style.cssText = `position:fixed;top:0;left:-10000px;width:${PAPER_WIDTH};height:100px;border:0;visibility:hidden`
  frame.srcdoc = htmlOf(page)
  const loaded = new Promise((done) =>
    frame.addEventListener("load", done, { once: true }),
  )
  document.body.append(frame)
  try {
    await loaded
    const laidOut = frame.contentDocument
    if (!laidOut) throw new Error("the page to print was closed")
    // A scroll bar would take some of the width.
    laidOut.documentElement.style.overflow = "hidden"
    await laidOut.fonts.ready
    const copies = laidOut.querySelectorAll("table")
    for (const [index, table] of tables.entries()) {
      const copy = copies[index]
      if (copy && canSplit(table)) splitRows(table, copy)
    }
  } finally {
    frame.remove()
  }
}

/** Makes a table of each row of `table`, as wide as those of `laidOut`. */
function splitRows(table: HTMLTableElement, laidOut: HTMLTableElement): void {
  const { width } = laidOut.getBoundingClientRect()
  if (width === 0) return
  table.style.display = "block"
  table.style.width = `${width}px`
  for (const part of table.querySelectorAll<HTMLElement>("thead, tbody"))
    part.style.display = "block"
  for (const [index, row] of [...table.rows].entries()) {
    row.style.display = "table"
    row.style.tableLayout = "fixed"
    row.style.width = "100%"
    row.style.breakInside = "avoid"
    for (const [at, cell] of [...row.cells].entries()) {
      const drawn = laidOut.rows[index]?.cells[at]
      if (!drawn) continue
      const share = (drawn.getBoundingClientRect().width / width) * 100
      cell.style.width = `${share}%`
      cell.style.minWidth = "0"
      cell.style.maxWidth = "none"
    }
  }
}
