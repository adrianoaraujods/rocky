/**
 * Moves a formula's references, as filling it into another cell does. Files
 * and Univer both keep a filled range's formula only once, with the cell it
 * was written for; Rocky keeps every cell's own.
 */

export const MAX_ROWS = 1_048_576
export const MAX_COLUMNS = 16_384
const REF_ERROR = "#REF!"

/** What must be skipped whole because it can look like a reference. */
const SKIPPED = [
  `"(?:[^"]|"")*"`, // text
  `'(?:[^']|'')*'`, // a sheet's name
  String.raw`#[A-Z/0]+[!?]?`, // an error, not a cell
  String.raw`\[(?:[^[\]]|\[[^[\]]*\])*\]`, // a table's column, a workbook
].join("|")
/** Names, functions, numbers, cells. */
const WORD = String.raw`[\p{L}\p{N}_.$\\?]+`
/** What can hold a reference; sheets joined by a colon keep their `!`. */
const TOKENS = new RegExp(`${SKIPPED}|${WORD}(?::${WORD})?!?`, "giu")
/** The words of a formula, what is skipped, and what is around arguments. */
export const WORDS = new RegExp(`${SKIPPED}|${WORD}!?|[(),;{}]`, "giu")
const CELL = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)$/i
const COLUMN = /^(\$?)([A-Z]{1,3})$/i
const ROW = /^(\$?)([1-9]\d*)$/

export function columnNumber(letters: string): number {
  let column = 0
  for (const letter of letters.toUpperCase())
    column = column * 26 + letter.charCodeAt(0) - 64
  return column
}

export function columnLetters(column: number): string {
  let letters = ""
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26))
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters
  return letters
}

/** A moved column or row, or nothing once it is off the sheet. */
function moved(
  part: string,
  absolute: string | undefined,
  by: number,
  max: number,
): number | undefined {
  const from = /^\d/.test(part) ? Number(part) : columnNumber(part)
  const to = absolute ? from : from + by
  return to >= 1 && to <= max ? to : undefined
}

function moveCell(token: string, rows: number, columns: number): string {
  const match = CELL.exec(token)
  if (!match) return token
  const [, columnFixed, letters = "", rowFixed, digits = ""] = match
  // Past the last column (`ABC1` is a cell, `XYZ1` is a name).
  if (columnNumber(letters) > MAX_COLUMNS) return token
  const column = moved(letters, columnFixed, columns, MAX_COLUMNS)
  const row = moved(digits, rowFixed, rows, MAX_ROWS)
  if (column === undefined || row === undefined) return REF_ERROR
  return `${columnFixed}${columnLetters(column)}${rowFixed}${row}`
}

/** `A:B` or `1:2`, or nothing for any other pair. */
function moveLines(
  from: string,
  to: string,
  rows: number,
  columns: number,
): string | undefined {
  for (const [pattern, by, max] of [
    [COLUMN, columns, MAX_COLUMNS],
    [ROW, rows, MAX_ROWS],
  ] as const) {
    const ends = [pattern.exec(from), pattern.exec(to)].map((match) => {
      if (!match) return undefined
      const [, fixed, part = ""] = match
      const line = moved(part, fixed, by, max)
      if (line === undefined) return REF_ERROR
      return `${fixed}${pattern === COLUMN ? columnLetters(line) : line}`
    })
    if (ends[0] === undefined || ends[1] === undefined) continue
    return ends.includes(REF_ERROR) ? REF_ERROR : ends.join(":")
  }
  return undefined
}

/** `formula` as it reads `rows` down and `columns` to the right of its cell. */
export function moveFormula(
  formula: string,
  rows: number,
  columns: number,
): string {
  if (rows === 0 && columns === 0) return formula
  return formula.replace(TOKENS, (token, offset: number) => {
    if (/^["'#[]/.test(token)) return token
    if (token.endsWith("!")) {
      // `Data!A1:Data!B2`: what comes before the colon is a cell of a sheet.
      const colon = token.indexOf(":")
      return colon > 0 && formula.charAt(offset - 1) === "!"
        ? moveCell(token.slice(0, colon), rows, columns) + token.slice(colon)
        : token
    }
    // A function's name (`LOG10(`) is not a cell.
    const isFunction = formula.charAt(offset + token.length) === "("
    const [from = "", to] = token.split(":")
    if (to === undefined)
      return isFunction ? token : moveCell(from, rows, columns)
    if (!isFunction) {
      const lines = moveLines(from, to, rows, columns)
      if (lines !== undefined) return lines
    }
    const end = isFunction ? to : moveCell(to, rows, columns)
    return `${moveCell(from, rows, columns)}:${end}`
  })
}

/**
 * `formula` without what it refers to: the same for as long as only its cells
 * move, or their sheets are renamed.
 */
export function formulaShape(formula: string): string {
  return formula
    .replace(TOKENS, (token, offset: number) => {
      if (token.startsWith('"')) return token
      if (token.startsWith("'") || token === REF_ERROR) return "_"
      if (token.endsWith("!")) return "_!"
      const isFunction = formula.charAt(offset + token.length) === "("
      const isReference = token
        .split(":")
        .every((part) => [CELL, COLUMN, ROW].some((each) => each.test(part)))
      // `2` alone is a number, and `X` a name.
      return !isFunction &&
        isReference &&
        (token.includes(":") || CELL.test(token))
        ? "_"
        : token.toUpperCase()
    })
    .replace(/\s+/g, "")
}

/** A line a reference names, counted from 1 as it does; `$` makes it fixed. */
export type ReferenceLine = { line: number; isFixed: boolean }

/** A cell or range in a formula: whole rows have no columns, and the other way round. */
export type Reference = {
  /** The sheet it names, if any. */
  sheet?: string
  rows?: [ReferenceLine, ReferenceLine]
  columns?: [ReferenceLine, ReferenceLine]
}

type End = { row?: ReferenceLine; column?: ReferenceLine }

const lineOf = (fixed: string | undefined, line: number): ReferenceLine => ({
  line,
  isFixed: fixed === "$",
})

/** One end of a range; a whole row or column only as part of one. */
function endOf(text: string, isRange: boolean): End | undefined {
  const cell = CELL.exec(text)
  if (cell && columnNumber(cell[2] ?? "") <= MAX_COLUMNS)
    return {
      row: lineOf(cell[3], Number(cell[4])),
      column: lineOf(cell[1], columnNumber(cell[2] ?? "")),
    }
  const column = isRange ? COLUMN.exec(text) : undefined
  if (column)
    return { column: lineOf(column[1], columnNumber(column[2] ?? "")) }
  const row = isRange ? ROW.exec(text) : undefined
  return row ? { row: lineOf(row[1], Number(row[2])) } : undefined
}

function writeReference({ rows, columns }: Reference): string {
  const ends = [0, 1].map((end) => {
    const [row, column] = [rows?.[end], columns?.[end]]
    return [
      column && (column.isFixed ? "$" : "") + columnLetters(column.line),
      row && (row.isFixed ? "$" : "") + row.line,
    ].join("")
  })
  return ends[0] === ends[1] && rows && columns
    ? (ends[0] ?? "")
    : ends.join(":")
}

/** A sheet's name as a formula has it. */
export function quoteSheet(name: string): string {
  return `'${name.replaceAll("'", "''")}'`
}

/**
 * `formula` with other references, and other names of sheets. Nothing when
 * one of them has nothing in its place, or is of a kind not known here (one
 * to a table, to another workbook, or across sheets).
 */
export function mapReferences(
  formula: string,
  moveTo: MoveTo,
  sheetNow: SheetNow,
): string | undefined {
  const { written, isKnown } = replaceReferences(formula, moveTo, sheetNow)
  return isKnown ? written : undefined
}

/** `formula` with other names of sheets, whatever else is in it. */
export function renameSheets(
  formula: string,
  sheetNow: (name: string) => string,
): string {
  return replaceReferences(formula, (reference) => reference, sheetNow).written
}

type MoveTo = (reference: Reference) => Reference | undefined
type SheetNow = (name: string) => string | undefined

/** What it cannot replace stays as it is, and is then not known. */
function replaceReferences(
  formula: string,
  moveTo: MoveTo,
  sheetNow: SheetNow,
): { written: string; isKnown: boolean } {
  let sheet: string | undefined
  let isKnown = true
  const unknown = (token: string) => {
    isKnown = false
    return token
  }
  const toSheet = (name: string, isQuoted: boolean, token: string) => {
    sheet = name
    const now = /[:[\]]/.test(name) ? undefined : sheetNow(name)
    if (now === undefined) return unknown(token)
    if (now === name) return token
    return quoteSheet(now) + (isQuoted ? "" : "!")
  }
  const toRange = (token: string, from: string, to?: string) => {
    const ofSheet = sheet
    sheet = undefined
    const isRange = to !== undefined
    const [start, end] = [endOf(from, isRange), endOf(to ?? from, isRange)]
    if (!start && !end) return token
    if (!start || !end || !start.row !== !end.row) return unknown(token)
    const now = moveTo({
      ...(ofSheet === undefined ? {} : { sheet: ofSheet }),
      ...(start.row && end.row ? { rows: [start.row, end.row] } : {}),
      ...(start.column && end.column
        ? { columns: [start.column, end.column] }
        : {}),
    })
    if (!now) return unknown(token)
    const text = writeReference(now)
    // `A1:A1` stays a range.
    return isRange && !text.includes(":") ? `${text}:${text}` : text
  }
  const written = formula.replace(TOKENS, (token, offset: number) => {
    if (token.startsWith('"')) return token
    if (token.startsWith("[") || token === REF_ERROR) return unknown(token)
    if (token.startsWith("#")) return token
    const next = formula.charAt(offset + token.length)
    if (token.startsWith("'"))
      return next === "!"
        ? toSheet(token.slice(1, -1).replaceAll("''", "'"), true, token)
        : unknown(token)
    const [from = "", to] = token.split(":")
    if (token.endsWith("!")) {
      // `Data!A1:Data!B2`: what comes before the colon is a cell of a sheet.
      if (to === undefined || formula.charAt(offset - 1) !== "!")
        return toSheet(token.slice(0, -1), false, token)
      return `${toRange(from, from)}:${toSheet(to.slice(0, -1), false, to)}`
    }
    if (next !== "(") return toRange(token, from, to)
    // `A1:INDEX(…)`
    return to === undefined ? token : `${toRange(from, from)}:${to}`
  })
  return { written, isKnown }
}

const OPERATOR = /[-+*/^&=<>]/

/** Functions of one value: of a range, they give one for each cell of it. */
const OF_ONE_VALUE =
  /^(ABS|CEILING|CODE|DAY|DATEVALUE|EXACT|FIND|FLOOR|HOUR|IF|INT|ISBLANK|ISERR|ISERROR|ISEVEN|ISLOGICAL|ISNA|ISNUMBER|ISODD|ISTEXT|LEFT|LEN|LOWER|MID|MINUTE|MOD|MONTH|NOT|PROPER|REPLACE|RIGHT|ROUND|ROUNDDOWN|ROUNDUP|SEARCH|SECOND|SIGN|SQRT|SUBSTITUTE|TEXT|TRIM|UPPER|VALUE|WEEKDAY|YEAR)$/i

/**
 * Whether `formula` works out something for each cell of a range
 * (`=SUM(A1:A3*B1:B3)`, `=MAX(LEN(A1:A9))`). Excel takes it for an array
 * formula only when the file says so.
 */
export function isForEachCell(formula: string): boolean {
  const text = formula.replace(/^=/, "")
  let called = ""
  let end = 0
  let start: number | undefined
  for (const { 0: token, index } of text.matchAll(TOKENS)) {
    start ??= index
    const next = text.slice(index + token.length).trimStart()
    // The sheet of the reference that follows.
    if (token.endsWith("!") || (token.startsWith("'") && next.startsWith("!")))
      continue
    const isRange = token
      .split(":")
      .every((part, _index, { length }) => length === 2 && endOf(part, true))
    if (isRange && !next.startsWith("(")) {
      const before = text.slice(end, start).trimEnd()
      if (OPERATOR.test(before.slice(-1)) || OPERATOR.test(next.charAt(0)))
        return true
      if (before.endsWith("(") && OF_ONE_VALUE.test(called)) return true
    }
    called = next.startsWith("(") ? token : ""
    end = index + token.length
    start = undefined
  }
  return false
}
