import { smallestChange } from "./text-change.ts"

// A GitHub table as its source lines: where every cell's text is, and the
// smallest changes that edit it. Offsets are relative to the table's start.

export type Align = "left" | "center" | "right" | null

type Cell = {
  /** The cell between its pipes, with its padding. */
  start: number
  end: number
  /** The cell's text, without its padding. */
  from: number
  to: number
}

type Line = {
  /** The whole line, without its line break. */
  start: number
  end: number
  /** What comes before the row: indentation and quote marks. */
  prefix: string
  cells: Cell[]
  /** Whether the row starts, and ends, with a pipe. */
  open: boolean
  close: boolean
}

export type TableModel = {
  source: string
  /** The header, then the body's rows; the row of dashes is apart. */
  rows: Line[]
  dashes: Line
  align: Align[]
  columns: number
}

export type TableChange = { from: number; to: number; insert: string }

/** An edit of a table, and the cell to go to after it. */
export type TableEdit = { changes: TableChange[]; row: number; column: number }

const DASHES = /^\s*(:?)-+(:?)\s*$/
/** Text that starts another block when no pipe comes before it. */
const STARTS_BLOCK = /^([-+*>#`~<=]|\d+[.)]|$)/

function readLine(source: string, start: number, end: number, first: boolean) {
  const text = source.slice(start, end)
  const prefix = first ? "" : (/^[\s>]*/.exec(text)?.[0] ?? "")
  const stop = start + text.trimEnd().length
  let at = start + prefix.length
  while (at < stop && /\s/.test(source.charAt(at))) at++
  const open = source[at] === "|"
  if (open) at++
  const pipes: number[] = []
  for (let i = at; i < stop; i++) {
    if (source[i] === "\\") i++
    else if (source[i] === "|") pipes.push(i)
  }
  const close = pipes.length > 0 && pipes.at(-1) === stop - 1
  if (!close) pipes.push(stop)
  const cells = pipes.map((pipe, index): Cell => {
    const cellStart = index === 0 ? at : (pipes[index - 1] ?? at) + 1
    const raw = source.slice(cellStart, pipe)
    const from = cellStart + (raw.length - raw.trimStart().length)
    return raw.trim() === ""
      ? { start: cellStart, end: pipe, from: cellStart, to: cellStart }
      : { start: cellStart, end: pipe, from, to: from + raw.trim().length }
  })
  return { start, end, prefix, cells, open, close }
}

/** Reads a table's source, which starts at its first row, or `null` when it
 * is not a table. */
export function readTable(source: string): TableModel | null {
  const lines: Line[] = []
  let start = 0
  for (const text of source.split("\n")) {
    const length = text.endsWith("\r") ? text.length - 1 : text.length
    lines.push(readLine(source, start, start + length, start === 0))
    start += text.length + 1
  }
  const [header, dashes, ...body] = lines
  if (!header || !dashes || header.cells.length !== dashes.cells.length)
    return null
  const align: Align[] = []
  for (const cell of dashes.cells) {
    const marks = DASHES.exec(source.slice(cell.start, cell.end))
    if (!marks) return null
    align.push(
      marks[1] ? (marks[2] ? "center" : "left") : marks[2] ? "right" : null,
    )
  }
  if (!source.slice(dashes.start, dashes.end).includes("|")) return null
  const rows = [header, ...body]
  return {
    source,
    rows,
    dashes,
    align,
    columns: Math.max(...rows.map((row) => row.cells.length)),
  }
}

/** A cell's source text; empty where the row is too short. */
export function cellSource(model: TableModel, row: number, column: number) {
  const cell = model.rows[row]?.cells[column]
  return cell ? model.source.slice(cell.from, cell.to) : ""
}

/** The text a cell stands for: a pipe is escaped only in the file. */
export function decodeCell(source: string): string {
  return source.replace(/\\([\\|])/g, (pair, char) =>
    char === "|" ? "|" : pair,
  )
}

/** The source of a cell's text: one line, with its pipes escaped. */
export function encodeCell(text: string): string {
  return text
    .replace(/\r?\n/g, "<br>")
    .replace(/\\[\s\S]|\|/g, (match) => (match === "|" ? "\\|" : match))
}

/** The cell at an offset of the table, and the offset in its source text. */
export function cellAt(model: TableModel, offset: number) {
  const row = Math.max(
    model.rows.findLastIndex((line) => line.start <= offset),
    0,
  )
  const cells = model.rows[row]?.cells ?? []
  const column = Math.max(
    cells.findLastIndex((cell) => cell.start <= offset),
    0,
  )
  const cell = cells[column]
  const at = cell ? Math.max(offset - cell.from, 0) : 0
  return {
    row,
    column,
    text: decodeCell(cellSource(model, row, column).slice(0, at)).length,
  }
}

const eol = (model: TableModel) =>
  model.source[model.rows[0]?.end ?? 0] === "\r" ? "\r\n" : "\n"

const lineText = (model: TableModel, line: Line) =>
  model.source.slice(line.start, line.end)

/** What makes a line read as `text`; nothing when it already does. */
function rewrite(model: TableModel, line: Line, text: string): TableChange[] {
  const before = lineText(model, line)
  if (before === text) return []
  const change = smallestChange(before, text)
  return [
    {
      from: line.start + change.from,
      to: line.start + change.to,
      insert: change.insert,
    },
  ]
}

/** The line's cells with their padding, at least `count` of them. */
function segments(
  model: TableModel,
  line: Line,
  count: number,
  empty = "  ",
): string[] {
  const outer = line.open && line.close
  const cells = line.cells.map((cell) =>
    outer
      ? model.source.slice(cell.start, cell.end)
      : ` ${model.source.slice(cell.from, cell.to)} `,
  )
  while (cells.length < count) cells.push(empty)
  return cells
}

function join(line: Line, cells: readonly string[]) {
  return `${line.prefix}|${cells.join("|")}|`
}

const DASH_CELL = " --- "

export function setCell(
  model: TableModel,
  row: number,
  column: number,
  source: string,
): TableChange[] {
  const line = model.rows[row]
  if (!line) return []
  const cell = line.cells[column]
  const exposed =
    (!line.open && column === 0 && STARTS_BLOCK.test(source)) ||
    (!line.close && column === line.cells.length - 1 && source === "")
  if (!cell || exposed) {
    const cells = segments(model, line, column + 1)
    cells[column] = ` ${source} `
    const changes = rewrite(model, line, join(line, cells))
    // The header and the row of dashes always have the same cells.
    if (row === 0 && !cell) {
      const dashes = segments(model, model.dashes, column + 1, DASH_CELL)
      changes.push(...rewrite(model, model.dashes, join(model.dashes, dashes)))
    }
    return changes
  }
  const before = model.source.slice(cell.from, cell.to)
  // A backslash at the end would escape the pipe after it.
  const guard =
    cell.to === cell.end && /(^|[^\\])(\\\\)*\\$/.test(source) ? " " : ""
  if (before === "") {
    if (source === "") return []
    const width = cell.end - cell.start
    const at = cell.start + Math.min(width, 1)
    return [
      {
        from: at,
        to: at,
        insert: `${width === 0 ? " " : ""}${source}${width < 2 ? " " : ""}`,
      },
    ]
  }
  const after = source + guard
  if (before === after) return []
  const change = smallestChange(before, after)
  return [
    {
      from: cell.from + change.from,
      to: cell.from + change.to,
      insert: change.insert,
    },
  ]
}

/** A new empty row before body row `row`, or after the last one. */
export function insertRow(
  model: TableModel,
  row: number,
  column = 0,
): TableEdit {
  const at = Math.min(Math.max(row, 1), model.rows.length)
  const above = at === 1 ? model.dashes : (model.rows[at - 1] ?? model.dashes)
  const cells = model.align.map(() => "  ")
  return {
    changes: [
      {
        from: above.end,
        to: above.end,
        insert: eol(model) + join(model.dashes, cells),
      },
    ],
    row: at,
    column,
  }
}

export function deleteRow(
  model: TableModel,
  row: number,
  column = 0,
): TableEdit | null {
  const line = model.rows[row]
  if (!line || row === 0) return null
  const above = row === 1 ? model.dashes : (model.rows[row - 1] ?? model.dashes)
  return {
    changes: [{ from: above.end, to: line.end, insert: "" }],
    row: Math.min(row, model.rows.length - 2),
    column,
  }
}

export function moveRow(
  model: TableModel,
  row: number,
  to: number,
  column = 0,
): TableEdit | null {
  const first = model.rows[Math.min(row, to)]
  const last = model.rows[Math.max(row, to)]
  if (!first || !last || row === to || Math.min(row, to) < 1) return null
  const lines = model.rows
    .slice(Math.min(row, to), Math.max(row, to) + 1)
    .map((line) => lineText(model, line))
  const [moved] = lines.splice(row < to ? 0 : -1, 1)
  if (moved === undefined) return null
  if (row < to) lines.push(moved)
  else lines.unshift(moved)
  const before = model.source.slice(first.start, last.end)
  const after = lines.join(eol(model))
  if (before === after) return { changes: [], row: to, column }
  const change = smallestChange(before, after)
  return {
    changes: [
      {
        from: first.start + change.from,
        to: first.start + change.to,
        insert: change.insert,
      },
    ],
    row: to,
    column,
  }
}

/** Changes every line that has the column; `count` is what the header and the
 * dashes need, so both keep the same number of cells. */
function editColumns(
  model: TableModel,
  count: number,
  applies: (line: Line) => boolean,
  edit: (cells: string[], empty: string) => void,
): TableChange[] {
  const [header, ...body] = model.rows
  if (!header) return []
  return [header, model.dashes, ...body].flatMap((line) => {
    const heading = line === header || line === model.dashes
    if (!heading && !applies(line)) return []
    const empty = line === model.dashes ? DASH_CELL : "  "
    const cells = segments(model, line, count, empty)
    edit(cells, empty)
    return rewrite(model, line, join(line, cells))
  })
}

export function insertColumn(
  model: TableModel,
  column: number,
  row = 0,
): TableEdit {
  return {
    changes: editColumns(
      model,
      column,
      (line) => line.cells.length >= Math.min(column, model.align.length),
      (cells, empty) => cells.splice(column, 0, empty),
    ),
    row,
    column,
  }
}

export function deleteColumn(
  model: TableModel,
  column: number,
  row = 0,
): TableEdit | null {
  // A column only some of the rows have is not in the header, which always
  // keeps one of its own.
  const extra = column >= model.align.length
  if (!extra && model.align.length < 2) return null
  return {
    changes: editColumns(
      model,
      0,
      (line) => line.cells.length > column,
      (cells) => {
        if (extra && cells.length <= column) return
        cells.splice(column, 1)
        // A row of one cell stays a row.
        if (cells.length === 0) cells.push("  ")
      },
    ),
    row,
    column: Math.min(column, model.columns - 2),
  }
}

export function moveColumn(
  model: TableModel,
  column: number,
  to: number,
  row = 0,
): TableEdit | null {
  if (to < 0 || to >= model.columns || to === column) return null
  return {
    changes: editColumns(
      model,
      Math.max(column, to) + 1,
      (line) => line.cells.length > Math.min(column, to),
      (cells) => {
        const [moved] = cells.splice(column, 1)
        if (moved !== undefined) cells.splice(to, 0, moved)
      },
    ),
    row,
    column: to,
  }
}

export function setAlign(
  model: TableModel,
  column: number,
  align: Align,
  row = 0,
): TableEdit {
  const cells = segments(model, model.dashes, column + 1, DASH_CELL)
  const cell = model.dashes.cells[column]
  const width = Math.max(cell ? cell.to - cell.from : 3, 3)
  const left = align === "left" || align === "center" ? ":" : ""
  const right = align === "right" || align === "center" ? ":" : ""
  const mark = left + "-".repeat(width - left.length - right.length) + right
  cells[column] = (cells[column] ?? DASH_CELL).replace(/:?-+:?/, mark)
  const changes = rewrite(model, model.dashes, join(model.dashes, cells))
  const header = model.rows[0]
  if (header && column >= header.cells.length)
    changes.push(
      ...rewrite(
        model,
        header,
        join(header, segments(model, header, column + 1)),
      ),
    )
  return {
    changes: changes.toSorted((a, b) => a.from - b.from),
    row,
    column,
  }
}

/** The source of a new, empty table: a header and one row. */
export function emptyTable(columns: number, lineBreak: string, prefix = "") {
  const line = (cell: string) => `|${`${cell}|`.repeat(columns)}`
  return [line("  "), line(DASH_CELL), line("  ")].join(lineBreak + prefix)
}

/** How many cells a line of dashes, or a typed header row, has. */
export function lineCells(text: string): {
  cells: number
  dashes: boolean
  header: boolean
} {
  const line = readLine(text, 0, text.length, false)
  const parts = line.cells.map((cell) => text.slice(cell.start, cell.end))
  const piped = text.includes("|")
  const dashes = piped && parts.every((part) => DASHES.test(part))
  return {
    cells: parts.length,
    dashes,
    header:
      line.open &&
      line.close &&
      !dashes &&
      parts.some((part) => part.trim() !== ""),
  }
}
