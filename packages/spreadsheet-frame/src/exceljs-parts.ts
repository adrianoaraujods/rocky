/**
 * ExcelJS with what it leaves out or gets wrong: it keeps no link's place
 * (`#…`), tooltip or range, takes a linked cell for text, rounds the numbers
 * it takes for dates, and goes through every cell a name or a rule is about,
 * be it a million. Its steps are methods of `workbook.xlsx`, which is where
 * this steps in.
 */
import ExcelJS from "exceljs"

import { fixExcelJS } from "./exceljs-fixes.ts"
import {
  attributeOf,
  decodeXml,
  elementsIn,
  encodeXml,
  endOfCells,
  takeKept,
} from "./kept.ts"
import { readPackage } from "./package.ts"
import type { KeptBook, KeptSheet, Name, TextRun } from "./workbook.ts"

/** A `<hyperlink>` of a sheet. */
export type SheetLink = {
  /** The cell or range it is on: `B2`, `A1:C3`. */
  ref: string
  /** The address, with a place in it after `#`; `#Sheet2!A1` in this workbook. */
  to: string
  tip?: string
}

export type LoadedWorkbook = {
  workbook: ExcelJS.Workbook
  /** The links of each sheet, by its id. */
  links: ReadonlyMap<number, SheetLink[]>
  /** What else ExcelJS does not say of each sheet, by its id. */
  parts: ReadonlyMap<number, SheetParts>
  /** The names, their sheets by their place among `workbook.worksheets`. */
  names: Name[]
  /** The font of a cell without a style. */
  font?: KeptBook["font"]
  /** The styles of conditional formats, as `<dxf>` elements. */
  conditionStyles: string[]
  theme?: string
  /** Whether dates are numbers of days since 1904-01-01. They are left as numbers. */
  date1904: boolean
}

export type SheetParts = ReturnType<typeof takeKept> & {
  /** The comments, by cell. */
  notes: { ref: string; texts: TextRun[] }[]
}

type Relationship = {
  Id: string
  Type: string
  Target: string
  TargetMode?: string
}

type CellModel = {
  type?: number
  styleId?: number
  value?: unknown
  result?: unknown
}

type SheetModel = {
  id: number
  name?: string
  sheetNo: string
  rows?: ({ cells?: (CellModel | undefined)[] } | undefined)[]
  hyperlinks?: {
    address: string
    rId?: string
    tooltip?: string
    /** Its `location`, when read. */
    target?: string
  }[]
  rels: Relationship[]
}

type StylesModel = {
  fonts: unknown[]
}

type Styles = {
  model: StylesModel
  map: { font: { toXml(font: unknown): string } }
  addStyleModel(style: object): number
  /** The number of a format, which is a new one unless it has one. */
  [ADD_FORMAT](code: string): number
}

type BookModel = {
  worksheets: SheetModel[]
  worksheetRels: Record<string, Relationship[] | undefined>
  comments: Record<
    string,
    { comments: { ref: string; note?: { texts?: TextRun[] } }[] } | undefined
  >
  themes?: Record<string, string>
  styles?: Styles
}

type Zip = { append(data: string, options: { name: string }): void }

type Step = (zip: Zip, model: BookModel) => Promise<void>

const ADD_FORMAT = "_addNumFmtStr"
const PROCESS_SHEET = "_processWorksheetEntry"
const PROCESS_COMMENTS = "_processCommentEntry"

/** The steps of ExcelJS's `XLSX` class that are changed here. */
type Steps = {
  parseWorkbook(
    stream: AsyncIterable<unknown>,
  ): Promise<{ definedNames?: unknown }>
  [PROCESS_SHEET](
    stream: AsyncIterable<unknown>,
    model: BookModel,
    sheetNo: string,
    ...rest: unknown[]
  ): Promise<void>
  [PROCESS_COMMENTS](
    stream: AsyncIterable<unknown>,
    ...rest: unknown[]
  ): Promise<void>
  reconcile(model: BookModel, options: unknown): void
  addWorkbook: Step
  addWorksheets: Step
  addStyles: Step
}

const stepsOf = (workbook: ExcelJS.Workbook) =>
  workbook.xlsx as unknown as Steps

async function textOf(stream: AsyncIterable<unknown>): Promise<string> {
  const chunks: unknown[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks.join("")
}

/** `text` as a stream, in pieces of the size ExcelJS makes. */
async function* streamOf(text: string): AsyncGenerator<string> {
  const size = 16 * 1024
  for (let at = 0; at < text.length; at += size) yield text.slice(at, at + size)
}

const COMMENTS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments"
const HYPERLINK =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"

/** Takes the links out of a sheet as read, so its cells stay what they are. */
function takeLinks(sheet: SheetModel, rels: Relationship[] = []): SheetLink[] {
  const links: SheetLink[] = []
  for (const { address, rId, tooltip, target } of sheet.hyperlinks ?? []) {
    const file = rels.find((rel) => rel.Id === rId)?.Target ?? ""
    const to = target ? `${file}#${target}` : file
    if (to && address)
      links.push({ ref: address, to, ...(tooltip ? { tip: tooltip } : {}) })
  }
  delete sheet.hyperlinks
  return links
}

/** Notes the numbers of a sheet, and the results in it, to put back in place of dates. */
function keepNumbers(sheet: SheetModel): () => void {
  const numbers: [CellModel, "value" | "result", unknown][] = []
  for (const row of sheet.rows ?? []) {
    for (const cell of row?.cells ?? []) {
      // Only a style makes a date of a number.
      if (!cell?.styleId) continue
      const { type, value, result } = cell
      if (type === ExcelJS.ValueType.Number && typeof value === "number")
        numbers.push([cell, "value", value])
      else if (result !== undefined && typeof result !== "object")
        numbers.push([cell, "result", result])
    }
  }
  return () => {
    for (const [cell, key, number] of numbers) {
      if (!(cell[key] instanceof Date)) continue
      cell[key] = number
      if (key === "value") cell.type = ExcelJS.ValueType.Number
    }
  }
}

/**
 * Takes the comments out of a sheet as read: ExcelJS loses one on a cell that
 * the file does not have.
 */
function takeNotes(model: BookModel, sheetNo: string): SheetParts["notes"] {
  const rels = model.worksheetRels[sheetNo] ?? []
  const target = rels.find(({ Type }) => Type === COMMENTS)?.Target ?? ""
  const comments = model.comments[target]?.comments
  if (!comments) return []
  model.worksheetRels[sheetNo] = rels.filter(({ Type }) => Type !== COMMENTS)
  return comments.map(({ ref, note }) => ({ ref, texts: note?.texts ?? [] }))
}

/** What a name has with something that is not kept, or that only macros use. */
const LOST_NAME = /\[|^\s*$/

/** The names in `xl/workbook.xml`, with `sheets` the ones ExcelJS found. */
function namesIn(xml: string, sheets: readonly string[]): Name[] {
  const inFile = elementsIn(xml, "sheet").map((tag) => attributeOf(tag, "name"))
  return elementsIn(xml, "definedName").flatMap((element) => {
    const get = (name: string) => attributeOf(element, name)
    const isSet = (name: string) => /^(1|true)$/.test(get(name) ?? "")
    const name = get("name")
    const formula = decodeXml(
      /^<[^>]*>([^<]*)</.exec(element)?.[1] ?? "",
    ).trim()
    const [scope, comment] = [get("localSheetId"), get("comment")]
    const sheet =
      scope === undefined
        ? undefined
        : sheets.indexOf(inFile[Number(scope)] ?? "")
    const isLost =
      LOST_NAME.test(formula) ||
      sheet === -1 ||
      ["function", "vbProcedure", "xlm"].some(isSet)
    if (!name || isLost) return []
    return [
      {
        name,
        formula,
        ...(sheet === undefined ? {} : { sheet }),
        ...(isSet("hidden") ? { hidden: true as const } : {}),
        ...(comment ? { comment } : {}),
      },
    ]
  })
}

export async function loadWorkbook(bytes: Uint8Array): Promise<LoadedWorkbook> {
  fixExcelJS()
  const source = await readPackage(bytes)
  const workbook = new ExcelJS.Workbook()
  const links = new Map<number, SheetLink[]>()
  const parts = new Map<number, SheetParts>()
  const kept = new Map<string, ReturnType<typeof takeKept>>()
  let bookXml = ""
  let font: KeptBook["font"]
  let theme: string | undefined
  const steps = stepsOf(workbook)
  const parseWorkbook = steps.parseWorkbook.bind(steps)
  steps.parseWorkbook = async (stream) => {
    bookXml = await textOf(stream)
    return parseWorkbook(
      streamOf(bookXml.replace(/<definedNames>[^]*<\/definedNames>/, () => "")),
    )
  }
  const processWorksheet = steps[PROCESS_SHEET].bind(steps)
  steps[PROCESS_SHEET] = async (_stream, model, sheetNo, ...rest) => {
    const taken = takeKept(source.sheets.get(sheetNo) ?? "")
    await processWorksheet(streamOf(taken.rest), model, sheetNo, ...rest)
    kept.set(sheetNo, { ...taken, rest: "" })
  }
  const processComments = steps[PROCESS_COMMENTS].bind(steps)
  steps[PROCESS_COMMENTS] = async (stream, ...rest) => {
    const xml = await textOf(stream)
    // ExcelJS reads only text that is in runs.
    const inRuns = xml.replace(
      /<text>\s*(<t[\s>][^]*?<\/t>)/g,
      "<text><r>$1</r>",
    )
    await processComments(streamOf(inRuns), ...rest)
  }
  const reconcile = steps.reconcile.bind(steps)
  steps.reconcile = (model, options) => {
    const taken = model.worksheets.map((sheet) => ({
      sheet,
      links: takeLinks(sheet, model.worksheetRels[sheet.sheetNo]),
      notes: takeNotes(model, sheet.sheetNo),
      restore: keepNumbers(sheet),
    }))
    const styles = model.styles?.model
    font = styles?.fonts?.[0] as KeptBook["font"]
    theme = model.themes?.theme1
    reconcile(model, options)
    // A sheet has its id only now.
    for (const { sheet, links: ofSheet, notes, restore } of taken) {
      restore()
      links.set(sheet.id, ofSheet)
      const ofKept = kept.get(sheet.sheetNo)
      if (ofKept) parts.set(sheet.id, { ...ofKept, notes })
    }
  }
  await workbook.xlsx.load(source.bytes as unknown as ArrayBuffer)
  return {
    workbook,
    links,
    parts,
    names: namesIn(
      bookXml,
      workbook.worksheets.map((sheet) => sheet.name),
    ),
    ...(font ? { font } : {}),
    conditionStyles: source.conditionStyles,
    ...(theme ? { theme } : {}),
    date1904: source.date1904,
  }
}

const attribute = (name: string, value: string | undefined) =>
  value === undefined ? "" : ` ${name}="${encodeXml(value)}"`

/** The `<hyperlinks>` of a sheet; the addresses go to its relationships. */
function linksXml(links: readonly SheetLink[], rels: Relationship[]): string {
  const elements = links.map(({ ref, to, tip }) => {
    const hash = to.indexOf("#")
    const hasPlace = hash >= 0 && hash < to.length - 1
    const target = hasPlace ? to.slice(0, hash) : to
    let id: string | undefined
    if (target) {
      id = `rId${rels.length + 1}`
      rels.push({
        Id: id,
        Type: HYPERLINK,
        Target: target,
        TargetMode: "External",
      })
    }
    const place = hasPlace ? to.slice(hash + 1) : undefined
    return `<hyperlink${attribute("ref", ref)}${attribute("r:id", id)}${attribute("location", place)}${attribute("tooltip", tip)}/>`
  })
  return `<hyperlinks>${elements.join("")}</hyperlinks>`
}

function namesXml(names: readonly Name[]): string {
  const elements = names.map(
    ({ name, formula, sheet, hidden, comment }) =>
      `<definedName${attribute("name", name)}${attribute("comment", comment)}${attribute("localSheetId", sheet?.toString())}${hidden ? ' hidden="1"' : ""}>${encodeXml(formula)}</definedName>`,
  )
  return elements.length > 0
    ? `<definedNames>${elements.join("")}</definedNames>`
    : ""
}

/** The elements of a sheet's rules, and what is kept of how it looks and prints. */
export type SheetAdditions = Pick<KeptSheet, "print" | "hidesOtherRows"> & {
  rules: string
}

/** What a file gets that ExcelJS does not write, by the ids of its sheets. */
export type WrittenParts = Pick<LoadedWorkbook, "links" | "names" | "font"> & {
  conditionStyles?: readonly string[]
  sheets: ReadonlyMap<number, SheetAdditions>
}

/** A `<dxf>` whose number format, if any, has the number it has in `styles`. */
function withFormatId(dxf: string, styles: Styles): string {
  return dxf.replace(/<numFmt\s[^>]*>/, (format) => {
    const code = attributeOf(format, "formatCode") ?? "General"
    return format.replace(
      /\snumFmtId="[^"]*"/,
      () => ` numFmtId="${styles[ADD_FORMAT](code)}"`,
    )
  })
}

/** The file of `workbook`, whose cells hold no links, with `parts`. */
export async function workbookBytes(
  workbook: ExcelJS.Workbook,
  { links, names, font, conditionStyles = [], sheets }: WrittenParts,
): Promise<Uint8Array> {
  fixExcelJS()
  const steps = stepsOf(workbook)
  const rewrite = (
    step: "addWorkbook" | "addWorksheets" | "addStyles",
    write: (xml: string, file: string) => string,
  ) => {
    const add = steps[step].bind(steps)
    steps[step] = (zip, model) =>
      add(
        {
          append: (data, options) =>
            zip.append(write(data, options.name), options),
        },
        model,
      )
  }
  rewrite("addWorkbook", (xml) =>
    xml.replace("</sheets>", () => `</sheets>${namesXml(names)}`),
  )
  const xmlOf = new Map<string, (xml: string) => string>()
  rewrite("addWorksheets", (xml, file) => xmlOf.get(file)?.(xml) ?? xml)
  const addWorksheets = steps.addWorksheets
  steps.addWorksheets = (zip, model) => {
    for (const sheet of model.worksheets) {
      const ofSheet = links.get(sheet.id) ?? []
      const { rules, print, hidesOtherRows } = sheets.get(sheet.id) ?? {}
      const ofLinks =
        ofSheet.length > 0 ? linksXml(ofSheet, sheet.rels) : undefined
      // Has ExcelJS write the element, in its place among the others.
      if (ofLinks) sheet.hyperlinks = [{ address: "A1" }]
      xmlOf.set(`xl/worksheets/sheet${sheet.id}.xml`, (xml) => {
        const end = endOfCells(xml)
        if (end < 0) return xml
        let after = xml.slice(end)
        if (ofLinks)
          after = after.replace(
            /<hyperlinks>[^]*?<\/hyperlinks>/,
            () => ofLinks,
          )
        if (print)
          after = after.replace(
            /<pageMargins[^>]*\/>(<pageSetup[^>]*\/>)?/,
            () => print,
          )
        if (rules)
          after = after.replace(
            /^<[^>]*>(<mergeCells.*?<\/mergeCells>)?/,
            (cells) => cells + rules,
          )
        let before = xml.slice(0, end)
        if (hidesOtherRows)
          before = before.replace("<sheetFormatPr", '$& zeroHeight="1"')
        return before + after
      })
    }
    return addWorksheets(zip, model)
  }
  let dxfs = ""
  rewrite("addStyles", (xml) =>
    xml.replace(/<dxfs[^>]*(\/>|>[^]*?<\/dxfs>)/, (none) => dxfs || none),
  )
  const addStyles = steps.addStyles
  steps.addStyles = (zip, model) => {
    const { styles } = model
    if (styles) {
      if (font) {
        // Has ExcelJS put its own font first, if no cell did.
        styles.addStyleModel({})
        styles.model.fonts[0] = styles.map.font.toXml(font)
      }
      if (conditionStyles.length > 0)
        dxfs = `<dxfs count="${conditionStyles.length}">${conditionStyles
          .map((style) => withFormatId(style, styles))
          .join("")}</dxfs>`
    }
    return addStyles(zip, model)
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
