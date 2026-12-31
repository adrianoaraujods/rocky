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

/**
 * Rows come and go in groups of about this many cells: the browser goes over
 * every cell on the page for each key typed in the note, so only the rows near
 * those that show are there.
 */
const GROUP_CELLS = 400
const GROUP_ROWS = { least: 5, most: 40 }
/** The most rows in a group that grows so as not to divide merged cells. */
const UNDIVIDED_ROWS = 60
/** How far from the rows that show there are more, in pixels. */
const NEAR = 400

/** The height of a row of one line and of the box, as in the style sheet. */
const ROW_REM = 2.25
const BOX_REM = 24

/** The tallest row that a file can ask for, in pixels, as in Excel. */
const MAX_ROW_HEIGHT = 546

/** A table that an embed shows, and how far its box was scrolled. */
export type ShownSheet = {
  path: string
  table: SheetTable
  top: number
  left: number
  /** How tall each group of rows was, where it is known. */
  heights?: (number | undefined)[]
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

type RowGroup = {
  start: number
  end: number
  /** The rest of merged cells that a group before it began, by column. */
  carried: Map<number, TableCell>
}

/** Divides the rows, not through merged cells unless they are very tall. */
function groupRows({ rows, columns }: SheetTable): RowGroup[] {
  const size = Math.min(
    Math.max(Math.ceil(GROUP_CELLS / (columns.length || 1)), GROUP_ROWS.least),
    GROUP_ROWS.most,
  )
  const groups: RowGroup[] = []
  let group: RowGroup = { start: 0, end: 0, carried: new Map() }
  let merged: { cell: TableCell; column: number; end: number }[] = []
  for (const [row, { cells }] of rows.entries()) {
    merged = merged.filter(({ end }) => end > row)
    const length = row - group.start
    if (length >= UNDIVIDED_ROWS || (length >= size && merged.length === 0)) {
      groups.push({ ...group, end: row })
      const carried = merged.map(({ cell, column, end }) => {
        const { fill, columnSpan } = cell
        const rest: TableCell = {
          text: "",
          rowSpan: end - row,
          ...(fill ? { fill } : {}),
          ...(columnSpan ? { columnSpan } : {}),
        }
        return [column, rest] as const
      })
      group = { start: row, end: row, carried: new Map(carried) }
    }
    for (const [column, cell] of cells.entries())
      if (cell && cell !== "merged" && cell.rowSpan)
        merged.push({ cell, column, end: row + cell.rowSpan })
  }
  return [...groups, { ...group, end: rows.length }]
}

function drawGroup(
  doc: Document,
  { rows }: SheetTable,
  { start, end, carried }: RowGroup,
): HTMLElement {
  const body = doc.createElement("tbody")
  for (let at = start; at < end; at++) {
    const { height, cells = [] } = rows[at] ?? {}
    const row = doc.createElement("tr")
    row.setAttribute("aria-rowindex", String(at + 1))
    if (height) row.style.height = `${pixels(height, MAX_ROW_HEIGHT)}px`
    for (const [column, cell] of cells.entries()) {
      const shown =
        cell === "merged" && at === start ? carried.get(column) : cell
      if (shown !== undefined && shown !== "merged")
        row.append(drawCell(doc, shown))
    }
    body.append(row)
  }
  return body
}

/** Puts the rows of a table in `scroller`, those near the ones that show. */
function drawRows(
  scroller: HTMLElement,
  element: HTMLElement,
  shown: ShownSheet,
) {
  const doc = scroller.ownerDocument
  const { table } = shown
  const rem =
    Number.parseFloat(getComputedStyle(doc.documentElement).fontSize) || 16
  const groups = groupRows(table)
  if (shown.heights?.length !== groups.length)
    shown.heights = groups.map(() => undefined)
  const { heights } = shown
  const guesses = groups.map(({ start, end }) =>
    table.rows
      .slice(start, end)
      .reduce(
        (sum, { height }) =>
          sum + Math.max(pixels(height, MAX_ROW_HEIGHT), ROW_REM * rem),
        0,
      ),
  )
  const heightOf = (group: number) => heights[group] ?? guesses[group] ?? 0
  const heightTo = (group: number) => {
    let sum = 0
    for (let at = 0; at < group; at++) sum += heightOf(at)
    return sum
  }
  /** The group at `top`, or the last one. */
  const groupAt = (top: number) => {
    let [at, bottom] = [0, heightOf(0)]
    while (at < groups.length - 1 && bottom <= top) bottom += heightOf(++at)
    return at
  }

  // They stand for the rows that are not there.
  const [above, below] = [doc.createElement("div"), doc.createElement("div")]
  scroller.append(above, element, below)
  const bodies = new Map<number, HTMLElement>()

  /** The groups where a selection of text starts and ends. */
  const heldBySelection = (): number[] => {
    const selection = doc.getSelection()
    if (!selection || selection.isCollapsed) return []
    return [...bodies]
      .filter(
        ([, body]) =>
          body.contains(selection.anchorNode) ||
          body.contains(selection.focusNode),
      )
      .map(([at]) => at)
  }

  /** Draws what is near `top`; whether that changed what is there. */
  const drawAt = (top: number, height: number): boolean => {
    // Selected text stays, however far the reader scrolls to select more.
    const held = heldBySelection()
    const first = Math.min(groupAt(top - NEAR), ...held)
    const last = Math.max(groupAt(top + height + NEAR), ...held)
    let changed = false
    for (const [at, body] of bodies)
      if (at < first || at > last) {
        body.remove()
        bodies.delete(at)
        changed = true
      }
    for (let at = first; at <= last; at++) {
      const group = groups[at]
      if (!group || bodies.has(at)) continue
      const body = drawGroup(doc, table, group)
      const next = [...bodies.keys()].filter((other) => other > at)
      element.insertBefore(body, bodies.get(Math.min(...next)) ?? null)
      bodies.set(at, body)
      changed = true
    }
    if (scroller.isConnected)
      for (const [at, body] of bodies)
        heights[at] = body.getBoundingClientRect().height || heights[at]
    above.style.height = `${heightTo(first)}px`
    below.style.height = `${heightTo(groups.length) - heightTo(last + 1)}px`
    return changed
  }

  return (wanted: number) => {
    const height = scroller.clientHeight || BOX_REM * rem
    // The table may be shorter than the one that was scrolled there.
    const most = Math.max(heightTo(groups.length) - height, 0)
    const top = Math.min(wanted, most)
    const at = groupAt(top)
    const into = top - heightTo(at)
    // Rows turn out taller or lower than guessed, which may call for others.
    for (let turn = 0; turn < 4; turn++)
      if (!drawAt(heightTo(at) + into, height)) break
    // The rows that show stay where they are.
    return heightTo(at) + into
  }
}

/** The box of a spreadsheet's embed, with the bar that names it. */
function drawBox(
  link: HTMLElement,
  { path, table }: Pick<ShownSheet, "path" | "table">,
): HTMLElement {
  const doc = link.ownerDocument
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
  box.append(bar)
  return box
}

/**
 * Draws a spreadsheet's embed: `link`, which opens the spreadsheet, as the bar
 * that names it, and the table in a box of its own. All text of the file is
 * put in as text, and of its colours and sizes only what is one.
 */
export function drawSheet(link: HTMLElement, shown: ShownSheet): HTMLElement {
  const doc = link.ownerDocument
  const { table } = shown
  const box = drawBox(link, shown)

  const scroller = doc.createElement("div")
  scroller.className = "rocky-sheet-scroll"
  scroller.tabIndex = 0
  scroller.setAttribute("role", "region")
  scroller.setAttribute("aria-label", link.textContent)
  const element = doc.createElement("table")
  const { group, width } = drawColumns(doc, table)
  element.style.width = width
  element.setAttribute("aria-rowcount", String(table.rows.length))
  element.append(group)
  const drawAt = drawRows(scroller, element, shown)
  drawAt(shown.top)
  const toEnd = () => {
    // Rows drawn there may be taller than guessed: the end is further down then.
    for (let turn = 0; turn < 4; turn++) {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" })
      drawAt(scroller.scrollTop)
    }
  }
  const isAtEnd = () =>
    scroller.scrollTop > 0 &&
    scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
  scroller.addEventListener(
    "scroll",
    () => {
      // Out of sight, it has no place.
      if (scroller.clientHeight === 0) return
      if (isAtEnd()) toEnd()
      else {
        const top = drawAt(scroller.scrollTop)
        if (Math.abs(top - scroller.scrollTop) >= 1) scroller.scrollTop = top
      }
      shown.top = scroller.scrollTop
      shown.left = scroller.scrollLeft
    },
    { passive: true },
  )
  // The browser glides there, past rows that move the end as they are drawn.
  scroller.addEventListener("keydown", (event) => {
    if (event.key !== "End" && event.key !== "Home") return
    if (event.shiftKey || event.altKey || event.metaKey) return
    event.preventDefault()
    if (event.key === "End") toEnd()
    else scroller.scrollTo({ top: 0, behavior: "instant" })
  })
  // Once it is on the page, and each time its note comes back in sight.
  new ResizeObserver(() => {
    if (scroller.clientHeight === 0) return
    const { top, left } = shown
    scroller.scrollTo({ top: drawAt(top), left, behavior: "instant" })
    drawAt(scroller.scrollTop)
  }).observe(scroller)
  box.append(scroller)
  return box
}

/**
 * Draws a spreadsheet's embed for paper: all of its rows, no wider than the
 * page. `link` names it, as in `drawSheet`.
 */
export function drawWholeSheet(
  link: HTMLElement,
  shown: Pick<ShownSheet, "path" | "table">,
): HTMLElement {
  const doc = link.ownerDocument
  const { table } = shown
  const box = drawBox(link, shown)
  const element = doc.createElement("table")
  const { group, width } = drawColumns(doc, table)
  element.style.width = width
  const rows = { start: 0, end: table.rows.length, carried: new Map() }
  element.append(group, drawGroup(doc, table, rows))
  box.append(element)
  return box
}
