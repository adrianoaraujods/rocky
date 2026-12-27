import type {
  SheetTable,
  TableAnswer,
  TableCell,
  TextLook,
} from "@rocky/spreadsheet-frame"

import { checkedColor, readableOn } from "./readable-color.ts"
import "./markdown-sheet.css"

/**
 * About what notes have behind their text (`--background`), towards the text:
 * what can be read there can be read on the page.
 */
const GROUNDS = { light: "#ffffff", dark: "#27272a" }

/** Cells drawn at a time; more are as the reader scrolls to them. */
const CELLS_AT_ONCE = 1500
/** How near the end of the rows that are there brings more, in pixels. */
const NEAR = 600

/** The height of a row of one line, as in the style sheet. */
const ROW_REM = 2.25

/** The tallest row that a file can ask for, in pixels, as in Excel. */
const MAX_ROW_HEIGHT = 546

/** A table that an embed shows, and how far its box was scrolled. */
export type ShownSheet = {
  path: string
  table: SheetTable
  top: number
  left: number
}

const quoted = (name: string | undefined) => `“${name ?? ""}”`

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** Why a spreadsheet's embed has no table to show. */
export function noTable(
  answer: Exclude<TableAnswer, { table: SheetTable }>,
  path: string,
): string {
  if ("missing" in answer)
    return `There is no ${answer.missing} ${quoted(answer.name)} in ${nameOf(path)}`
  const { of, name, nothing } = answer
  if (of === "cells") return `The cells ${name ?? ""} are ${nothing}`
  return `${of === "file" ? "This spreadsheet" : `The sheet ${quoted(name)}`} is ${nothing}`
}

/** A number from a file as a length: it may be anything. */
const pixels = (value: unknown, most: number) =>
  Math.min(Math.max(Number(value) || 0, 0), most)

function applyLook(
  element: HTMLElement,
  look: TextLook | undefined,
  fill?: string,
) {
  const { style } = element
  if (look?.bold) style.fontWeight = "600"
  if (look?.italic) style.fontStyle = "italic"
  const lines = [look?.underline && "underline", look?.strike && "line-through"]
  const line = lines.filter(Boolean).join(" ")
  if (line) style.textDecorationLine = line
  const color = checkedColor(look?.color)
  if (!color && !fill) return
  element.dataset.colored = ""
  for (const theme of ["light", "dark"] as const)
    style.setProperty(
      `--rocky-sheet-${theme}`,
      readableOn(fill ?? GROUNDS[theme], color),
    )
}

function drawCell(doc: Document, cell: TableCell | null): HTMLElement {
  const element = doc.createElement("td")
  if (!cell) return element
  const fill = checkedColor(cell.fill)
  if (fill) element.style.backgroundColor = fill
  applyLook(element, cell.look, fill)
  if (cell.align === "right" || cell.align === "center")
    element.style.textAlign = cell.align
  if (cell.verticalAlign === "top" || cell.verticalAlign === "middle")
    element.style.verticalAlign = cell.verticalAlign
  if (cell.isNumber) element.dataset.number = ""
  if (cell.rowSpan) element.setAttribute("rowspan", String(cell.rowSpan))
  if (cell.columnSpan) element.setAttribute("colspan", String(cell.columnSpan))
  if (cell.parts)
    for (const { text, look } of cell.parts) {
      const part = doc.createElement("span")
      part.textContent = text
      applyLook(part, look, look?.color ? fill : undefined)
      element.append(part)
    }
  else element.textContent = cell.text
  return element
}

/** The columns, as wide as in the file or as their text needs, and all of them. */
function drawColumns(doc: Document, { columns }: SheetTable) {
  const group = doc.createElement("colgroup")
  let [characters, padded, bare] = [0, 0, 0]
  for (const { width, characters: needed } of columns) {
    const column = doc.createElement("col")
    const wide = pixels(width, 640)
    const count = pixels(needed, 100)
    if (count === 0) {
      // Nothing in it to read: often there to keep others apart.
      bare += wide
      column.style.width = `${wide}px`
    } else {
      // A character is about 8 pixels wide.
      const most = Math.ceil(Math.max(count + 0.5, (wide - 24) / 8))
      characters += most
      padded++
      column.style.width = `calc(${most}ch + 1.5rem)`
    }
    group.append(column)
  }
  return {
    group,
    width: `calc(${characters}ch + ${padded * 1.5}rem + ${bare}px)`,
  }
}

const share = (shown: number, all: number, what: string) =>
  all > shown
    ? `${shown.toLocaleString("en")} of ${all.toLocaleString("en")} ${what}`
    : undefined

/** What the bar says of the part that shows of a table too large to show. */
function partOf({ rows, columns, total }: SheetTable): string | undefined {
  if (!total) return undefined
  const parts = [
    share(rows.length, total.rows, "rows"),
    share(columns.length, total.columns, "columns"),
  ].filter(Boolean)
  return parts.length > 0 ? `First ${parts.join(", ")}` : undefined
}

/**
 * Draws a spreadsheet's embed: `link`, which opens the spreadsheet, as the bar
 * that names it, and the table in a box of its own. All text of the file is
 * put in as text, and of its colours and sizes only what is one.
 */
export function drawSheet(link: HTMLElement, shown: ShownSheet): HTMLElement {
  const doc = link.ownerDocument
  const { table, path } = shown
  const box = doc.createElement("span")
  box.className = "rocky-sheet"

  const bar = doc.createElement("span")
  bar.className = "rocky-sheet-bar"
  link.textContent = [nameOf(path), table.sheet, table.cells]
    .filter((part) => part !== undefined)
    .join(" › ")
  // It names itself.
  link.removeAttribute("aria-label")
  bar.append(link)
  const part = partOf(table)
  if (part) {
    const note = doc.createElement("span")
    note.className = "rocky-sheet-part"
    note.textContent = part
    bar.append(note)
  }

  const scroller = doc.createElement("div")
  scroller.className = "rocky-sheet-scroll"
  scroller.tabIndex = 0
  scroller.setAttribute("role", "region")
  scroller.setAttribute("aria-label", link.textContent)
  const element = doc.createElement("table")
  const { group, width } = drawColumns(doc, table)
  element.style.width = width
  const body = doc.createElement("tbody")
  element.append(group, body)
  // Stands for the rows that are not drawn yet.
  const rest = doc.createElement("div")
  scroller.append(element, rest)

  let step = Math.max(1, Math.ceil(CELLS_AT_ONCE / (table.columns.length || 1)))
  let drawn = 0
  const drawMore = () => {
    const rows = table.rows.slice(drawn, drawn + step)
    drawn += rows.length
    // Far away, it takes a few turns and not a hundred.
    step *= 2
    body.append(
      ...rows.map(({ height, cells }) => {
        const row = doc.createElement("tr")
        if (height) row.style.height = `${pixels(height, MAX_ROW_HEIGHT)}px`
        for (const cell of cells)
          if (cell !== "merged") row.append(drawCell(doc, cell))
        return row
      }),
    )
    rest.style.height = `${(table.rows.length - drawn) * ROW_REM}rem`
  }
  const fillTo = (bottom: number) => {
    while (drawn < table.rows.length && element.offsetHeight < bottom + NEAR)
      drawMore()
  }
  drawMore()
  scroller.addEventListener(
    "scroll",
    () => {
      shown.top = scroller.scrollTop
      shown.left = scroller.scrollLeft
      fillTo(scroller.scrollTop + scroller.clientHeight)
    },
    { passive: true },
  )
  const { top, left } = shown
  if (top > 0 || left > 0)
    // Once it is on the page.
    requestAnimationFrame(() => {
      if (!scroller.isConnected) return
      fillTo(top + scroller.clientHeight)
      scroller.scrollTo({ top, left, behavior: "instant" })
    })
  box.append(bar, scroller)
  return box
}
