/**
 * The rules of a sheet (conditional formats, data validation) and what it
 * prints, as an `.xlsx` has them: taken out of its XML, and put back for where
 * their cells are now. One that would no longer be about the right cells is
 * left out.
 */
import {
  MAX_COLUMNS,
  MAX_ROWS,
  type Reference,
  type ReferenceLine,
  columnLetters,
  columnNumber,
  mapReferences,
} from "./formula.ts"
import { type Lines, type Run, type Span, lineNow, spanNow } from "./lines.ts"
import type { KeptSheet, Merge, Sheet } from "./workbook.ts"

const ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
}

export function decodeXml(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi,
    (entity, decimal, hex, name) => {
      if (name) return ENTITIES[name] ?? entity
      const code = decimal ? Number(decimal) : Number.parseInt(hex, 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity
    },
  )
}

export function encodeXml(text: string): string {
  return (
    text
      // XML has no way to write the other control characters.
      // oxlint-disable-next-line no-control-regex
      .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replace(/[\t\n\r]/g, (space) => `&#${space.charCodeAt(0)};`)
  )
}

/** The value of an attribute in an element's opening tag. */
export function attributeOf(xml: string, name: string): string | undefined {
  const tag = /^<[^>]*>/.exec(xml)?.[0] ?? ""
  const value = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(
    tag,
  )
  return value ? decodeXml(value[1] ?? value[2] ?? "") : undefined
}

export const elementPattern = (name: string) =>
  new RegExp(`<${name}(?:\\s[^>]*)?(?:/>|(?<!/)>[^]*?</${name}>)`, "g")

/** All `<name …>` elements in `xml`, whole. */
export function elementsIn(xml: string, name: string): string[] {
  return xml.match(elementPattern(name)) ?? []
}

/**
 * An element without what only newer programs read, which names things a
 * written file no longer declares; nothing if it cannot do without.
 */
export function plain(xml: string): string | undefined {
  const text = xml
    .replace(
      /<mc:AlternateContent>[^]*?(?:<mc:Fallback>([^]*?)<\/mc:Fallback>\s*)?<\/mc:AlternateContent>/g,
      (_all, fallback = "") => fallback,
    )
    .replace(/<extLst>[^]*?<\/extLst>/g, "")
    .replace(/\s\w+:\w+="[^"]*"/g, "")
  return /<\w+:/.test(text) ? undefined : text
}

const isElement = (xml: string | undefined): xml is string => xml !== undefined

/** A list from another sheet, which Excel keeps apart, as any other rule. */
function asValidation(xml: string): string | undefined {
  const cells = /<xm:sqref>([^<]*)<\/xm:sqref>/.exec(xml)?.[1]
  if (!cells) return undefined
  return plain(
    xml
      .replace(/<xm:sqref>[^<]*<\/xm:sqref>/, "")
      .replace(/<\/?xm:f>/g, "")
      .replaceAll("x14:", "")
      .replace(/^<dataValidation/, `<dataValidation sqref="${cells}"`),
  )
}

/** The elements that say how to print, in the order a sheet has them. */
const PRINT = ["printOptions", "pageMargins", "pageSetup", "headerFooter"]

type SheetXml = Pick<
  KeptSheet,
  "conditions" | "validations" | "print" | "hidesOtherRows"
> & {
  /** The rows whose height was set by hand, counted from 1. */
  setHeights: ReadonlySet<number>
  /** The rows that are hidden by having no height. */
  flatRows: ReadonlySet<number>
  /** The sheet without what was taken. */
  rest: string
}

/** Where the cells of a sheet's XML end, or -1. */
export function endOfCells(xml: string): number {
  const end = xml.lastIndexOf("</sheetData>")
  return end < 0 ? xml.search(/<sheetData\s*\/>/) : end
}

/** Takes what is kept as XML out of a sheet's. */
export function takeKept(xml: string): SheetXml {
  const setHeights = new Set<number>()
  for (const [tag] of xml.matchAll(/<row\s[^>]*\scustomHeight=[^>]*>/g))
    if (/^(1|true)$/.test(attributeOf(tag, "customHeight") ?? ""))
      setHeights.add(Number(attributeOf(tag, "r")))
  const flatRows = new Set<number>()
  for (const [tag] of xml.matchAll(/<row\s[^>]*\sht="0(?:\.0*)?"[^>]*>/g))
    flatRows.add(Number(attributeOf(tag, "r")))
  const end = endOfCells(xml)
  if (end < 0) return { setHeights, flatRows, rest: xml }
  // To ExcelJS, a column with no width is one that does not say its width.
  const cells = xml
    .slice(0, end)
    .replace(/<col\s[^>]*>/g, (tag) =>
      Number(attributeOf(tag, "width") ?? 1) === 0
        ? tag.replace(/\shidden="[^"]*"/, "").replace("<col", '<col hidden="1"')
        : tag,
    )
  const after = xml.slice(end)
  const conditions = elementsIn(after, "conditionalFormatting")
    .map(plain)
    .filter(isElement)
  const validations = [
    ...elementsIn(after, "dataValidation").map(plain),
    ...elementsIn(after, "x14:dataValidation").map(asValidation),
  ].filter(isElement)
  const print = PRINT.flatMap((name) => elementsIn(after, name).slice(0, 1))
    .map(plain)
    .join("")
  const rest = [
    "conditionalFormatting",
    "dataValidations",
    "extLst",
    ...PRINT,
  ].reduce((text, name) => text.replace(elementPattern(name), ""), after)
  return {
    ...(conditions.length > 0 ? { conditions } : {}),
    ...(validations.length > 0 ? { validations } : {}),
    ...(print ? { print } : {}),
    ...(/<sheetFormatPr\s[^>]*\bzeroHeight="(1|true)"/.test(cells)
      ? { hidesOtherRows: true }
      : {}),
    setHeights,
    flatRows,
    rest: cells + rest,
  }
}

/** A sheet of the file: what it was called, and where its cells are now. */
type Place = Pick<Sheet, "name" | "lines" | "moved">

const AS_IN_FILE: Lines = {
  rows: [{ from: 0, at: 0, length: MAX_ROWS }],
  columns: [{ from: 0, at: 0, length: MAX_COLUMNS }],
}

/** The sheets of the file that are left, by the names they had in it. */
export function placesOf(sheets: readonly Sheet[]): Map<string, Place> {
  return new Map(
    sheets.flatMap((sheet) =>
      sheet.kept && sheet.origin !== undefined
        ? [[sheet.kept.name.toLowerCase(), sheet] as const]
        : [],
    ),
  )
}

function overlaps(a: Merge, b: Merge): boolean {
  return (
    a.startRow <= b.endRow &&
    a.endRow >= b.startRow &&
    a.startColumn <= b.endColumn &&
    a.endColumn >= b.startColumn
  )
}

/** `area` without the cells of `hole`, in up to four pieces. */
function without(area: Merge, hole: Merge): Merge[] {
  if (!overlaps(area, hole)) return [area]
  const startRow = Math.max(area.startRow, hole.startRow)
  const endRow = Math.min(area.endRow, hole.endRow)
  return [
    { ...area, endRow: hole.startRow - 1 },
    { ...area, startRow: hole.endRow + 1 },
    { ...area, startRow, endRow, endColumn: hole.startColumn - 1 },
    { ...area, startRow, endRow, startColumn: hole.endColumn + 1 },
  ].filter(
    (piece) =>
      piece.startRow <= piece.endRow && piece.startColumn <= piece.endColumn,
  )
}

/** The cells of an `sqref`: `A1:B9 D:D`. */
function areasOf(sqref: string): Merge[] | undefined {
  const areas = sqref
    .trim()
    .split(/\s+/)
    .map((each): Merge | undefined => {
      const match = /^\$?([A-Z]*)\$?(\d*)(?::\$?([A-Z]*)\$?(\d*))?$/i.exec(each)
      if (!match || !each) return undefined
      const [, left = "", top = "", right = left, bottom = top] = match
      return {
        startRow: top ? Number(top) - 1 : 0,
        endRow: bottom ? Number(bottom) - 1 : MAX_ROWS - 1,
        startColumn: left ? columnNumber(left) - 1 : 0,
        endColumn: right ? columnNumber(right) - 1 : MAX_COLUMNS - 1,
      }
    })
  return areas.every((area) => area !== undefined) ? areas : undefined
}

function writeArea(area: Merge): string {
  const from = `${columnLetters(area.startColumn + 1)}${area.startRow + 1}`
  const to = `${columnLetters(area.endColumn + 1)}${area.endRow + 1}`
  return from === to ? from : `${from}:${to}`
}

/** For rows or columns: the first of a rule's cells, in the file and now. */
type Anchor = {
  /** What the rule's formulas are written for. */
  written: number
  /** The first and last line that is left. */
  first: number
  last: number
  /** Where the rule starts now. */
  now: number
}

/** A rule's cells as they are now, and what its formulas count from. */
function moveAreas(areas: readonly Merge[], { lines, moved }: Place) {
  const { rows, columns } = lines ?? AS_IN_FILE
  const left = (moved ?? []).reduce<Merge[]>(
    (pieces, hole) => pieces.flatMap((piece) => without(piece, hole)),
    [...areas],
  )
  const spans = left.flatMap(({ startRow, endRow, startColumn, endColumn }) => {
    const row = spanNow(rows, { start: startRow, end: endRow }, MAX_ROWS)
    const column = spanNow(
      columns,
      { start: startColumn, end: endColumn },
      MAX_COLUMNS,
    )
    return row && column ? [{ row, column }] : []
  })
  if (spans.length === 0) return undefined
  const anchorOf = (
    axis: "row" | "column",
    start: "startRow" | "startColumn",
  ): Anchor => ({
    written: Math.min(...areas.map((area) => area[start])),
    first: Math.min(...spans.map((span) => span[axis].first)),
    last: Math.max(...spans.map((span) => span[axis].last)),
    now: Math.min(...spans.map((span) => span[axis].start)),
  })
  return {
    /** Those of the file that are left. */
    cells: left,
    areas: spans.map(
      ({ row, column }): Merge => ({
        startRow: row.start,
        endRow: row.end,
        startColumn: column.start,
        endColumn: column.end,
      }),
    ),
    row: anchorOf("row", "startRow"),
    column: anchorOf("column", "startColumn"),
  }
}

/**
 * Where a relative line of a rule's formula is now. It is as far from each of
 * the rule's cells as before: a rule for all of them has no other way to say
 * it. Nothing when that would be another line for the most of them.
 */
function moveRelative(
  line: number,
  { written, first, last, now }: Anchor,
  own: readonly Run[],
  runs: readonly Run[],
  max: number,
): number | undefined {
  const by = line - written
  const until = Math.min(last, max - 1 - Math.max(by, 0))
  const offsetAt = (at: number) => {
    const [from, to] = [lineNow(own, at), lineNow(runs, at + by)]
    return from === undefined || to === undefined ? undefined : to - from
  }
  const [start, end] = [offsetAt(first), offsetAt(until)]
  const offset =
    start === end ? start : [start, end].find((each) => each === by)
  const result = offset === undefined ? -1 : now + offset
  return first + by >= 0 && result >= 0 && result < max ? result : undefined
}

type Moved = NonNullable<ReturnType<typeof moveAreas>>

const reach = (
  ends: Reference["rows"],
  written: number,
  from: Span,
  max: number,
): Span => {
  if (!ends) return { start: 0, end: max - 1 }
  const lines = ends.flatMap(({ line, isFixed }) =>
    isFixed
      ? [line - 1]
      : [from.start, from.end].map((each) => line - 1 - written + each),
  )
  return { start: Math.min(...lines), end: Math.max(...lines) }
}

/** The cells of the file that a formula looks at from any of `cells`. */
function reachOf(
  { rows, columns }: Reference,
  { cells, row, column }: Moved,
): Merge[] {
  return cells.map(({ startRow, endRow, startColumn, endColumn }) => {
    const inRows = reach(
      rows,
      row.written,
      { start: startRow, end: endRow },
      MAX_ROWS,
    )
    const inColumns = reach(
      columns,
      column.written,
      { start: startColumn, end: endColumn },
      MAX_COLUMNS,
    )
    return {
      startRow: inRows.start,
      endRow: inRows.end,
      startColumn: inColumns.start,
      endColumn: inColumns.end,
    }
  })
}

/** Moves the references of a formula, `from` being the cells it is a rule for. */
function moveReferences(
  formula: string,
  own: Place,
  places: ReadonlyMap<string, Place>,
  from?: Moved,
): string | undefined {
  const ownLines = own.lines ?? AS_IN_FILE
  const moveTo = (reference: Reference): Reference | undefined => {
    const place =
      reference.sheet === undefined
        ? own
        : places.get(reference.sheet.toLowerCase())
    if (!place) return undefined
    const lines = place.lines ?? AS_IN_FILE
    const move = (
      ends: [ReferenceLine, ReferenceLine] | undefined,
      axis: "rows" | "columns",
      anchor: Anchor | undefined,
      max: number,
    ): [ReferenceLine, ReferenceLine] | undefined => {
      if (!ends) return undefined
      const [first, second] = ends
      const isFixed = !anchor || (first.isFixed && second.isFixed)
      const span = { start: first.line - 1, end: second.line - 1 }
      const now = isFixed ? spanNow(lines[axis], span, max) : undefined
      const [start, end] = isFixed
        ? [now?.start, now?.end]
        : ends.map(({ line, isFixed: stays }) =>
            stays
              ? lineNow(lines[axis], line - 1)
              : moveRelative(
                  line - 1,
                  anchor,
                  ownLines[axis],
                  lines[axis],
                  max,
                ),
          )
      if (start === undefined || end === undefined) return undefined
      return [
        { ...first, line: start + 1 },
        { ...second, line: end + 1 },
      ]
    }
    const rows = move(reference.rows, "rows", from?.row, MAX_ROWS)
    const columns = move(
      reference.columns,
      "columns",
      from?.column,
      MAX_COLUMNS,
    )
    if ((reference.rows && !rows) || (reference.columns && !columns))
      return undefined
    // What a rule looks at is no longer all where it was.
    const looksAtMoved =
      from &&
      place.moved?.length &&
      reachOf(reference, from).some((cells) =>
        place.moved?.some((area) => overlaps(area, cells)),
      )
    if (looksAtMoved) return undefined
    return { ...(rows ? { rows } : {}), ...(columns ? { columns } : {}) }
  }
  return mapReferences(
    formula,
    moveTo,
    (name) => places.get(name.toLowerCase())?.name,
  )
}

/** `xml` with every formula in it moved, or nothing when one cannot be. */
function moveFormulas(
  xml: string,
  move: (formula: string) => string | undefined,
): string | undefined {
  let isWhole = true
  const moved = (formula: string) => {
    const result = move(decodeXml(formula))
    if (result === undefined) isWhole = false
    return encodeXml(result ?? "")
  }
  const text = xml
    .replace(
      /(<(formula[12]?)>)([^<]*)(<\/\2>)/g,
      (_all, open, _name, formula, close) => open + moved(formula) + close,
    )
    // The ends of a scale can be formulas too.
    .replace(
      /(<cfvo\s[^>]*?\bval=")([^"]*)(")/g,
      (all, open, formula, close) =>
        Number.isNaN(Number(formula)) ? open + moved(formula) + close : all,
    )
  return isWhole ? text : undefined
}

/** `xml`, a rule or a group of them, for where its cells are now. */
function moveRule(
  xml: string,
  move: (xml: string, moved: Moved) => string | undefined,
  sheet: Place,
): string[] {
  const areas = areasOf(attributeOf(xml, "sqref") ?? "")
  const moved = areas && moveAreas(areas, sheet)
  const text = moved && move(xml, moved)
  if (!text) return []
  const sqref = moved.areas.map(writeArea).join(" ")
  return [text.replace(/\ssqref="[^"]*"/, () => ` sqref="${sqref}"`)]
}

/** The elements for the rules of a sheet, in the order a file has them. */
export function rulesXml(
  sheet: Sheet,
  places: ReadonlyMap<string, Place>,
): string {
  const { conditions = [], validations = [] } = sheet.kept ?? {}
  const formulas = (xml: string, moved: Moved) =>
    moveFormulas(xml, (formula) =>
      moveReferences(formula, sheet, places, moved),
    )
  const written = conditions.flatMap((xml) =>
    moveRule(
      xml,
      (group, moved) => {
        const rules = elementsIn(group, "cfRule").flatMap(
          (rule) => formulas(rule, moved) ?? [],
        )
        const open = /^<[^>]*>/.exec(group)?.[0] ?? ""
        return rules.length > 0
          ? `${open}${rules.join("")}</conditionalFormatting>`
          : undefined
      },
      sheet,
    ),
  )
  const checks = validations.flatMap((xml) => moveRule(xml, formulas, sheet))
  if (checks.length > 0)
    written.push(
      `<dataValidations count="${checks.length}">${checks.join("")}</dataValidations>`,
    )
  return written.join("")
}

/** What `formula` (a print area) refers to, as it is now. */
export function movePrinted(
  formula: string,
  sheet: Place,
  places: ReadonlyMap<string, Place>,
): string | undefined {
  return moveReferences(formula, sheet, places)
}
