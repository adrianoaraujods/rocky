/**
 * Moves a formula's references, as filling it into another cell does. Files
 * and Univer both keep a filled range's formula only once, with the cell it
 * was written for; Rocky keeps every cell's own.
 */

export const MAX_ROWS = 1_048_576
export const MAX_COLUMNS = 16_384
const REF_ERROR = "#REF!"

/** What can hold a reference, or must be skipped whole because it looks like one. */
const TOKENS = new RegExp(
  [
    `"(?:[^"]|"")*"`, // text
    `'(?:[^']|'')*'`, // a sheet's name
    String.raw`#[A-Z/0]+[!?]?`, // an error, not a cell
    String.raw`\[(?:[^[\]]|\[[^[\]]*\])*\]`, // a table's column, a workbook
    // Names, functions, numbers, cells; sheets joined by a colon keep their `!`.
    String.raw`[\p{L}\p{N}_.$\\?]+(?::[\p{L}\p{N}_.$\\?]+)?!?`,
  ].join("|"),
  "giu",
)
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
