/**
 * ExcelJS with what it leaves out or gets wrong: it keeps no link's place
 * (`#…`), tooltip or range, takes a linked cell for text, and rounds the
 * numbers it takes for dates. Its steps are methods of `workbook.xlsx`, which
 * is where this steps in.
 */
import ExcelJS from "exceljs"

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
  /** Whether dates are numbers of days since 1904-01-01. They are left as numbers. */
  date1904: boolean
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

type BookModel = {
  worksheets: SheetModel[]
  worksheetRels: Record<string, Relationship[] | undefined>
}

type Zip = { append(data: string, options: { name: string }): void }

/** The steps of ExcelJS's `XLSX` class that are changed here. */
type Steps = {
  parseWorkbook(stream: AsyncIterable<unknown>): Promise<unknown>
  reconcile(model: BookModel, options: unknown): void
  addWorksheets(zip: Zip, model: BookModel): Promise<void>
}

const stepsOf = (workbook: ExcelJS.Workbook) =>
  workbook.xlsx as unknown as Steps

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

export async function loadWorkbook(bytes: Uint8Array): Promise<LoadedWorkbook> {
  const workbook = new ExcelJS.Workbook()
  const links = new Map<number, SheetLink[]>()
  let date1904 = false
  const steps = stepsOf(workbook)
  const parseWorkbook = steps.parseWorkbook.bind(steps)
  steps.parseWorkbook = async (stream) => {
    const chunks: unknown[] = []
    for await (const chunk of stream) chunks.push(chunk)
    // ExcelJS knows `1`, but not the `true` LibreOffice writes.
    date1904 = /<(?:\w+:)?workbookPr\s[^>]*\bdate1904=["'](?:1|true)["']/.test(
      chunks.join(""),
    )
    return parseWorkbook(
      (async function* () {
        yield* chunks
      })(),
    )
  }
  const reconcile = steps.reconcile.bind(steps)
  steps.reconcile = (model, options) => {
    const taken = model.worksheets.map((sheet) => ({
      sheet,
      links: takeLinks(sheet, model.worksheetRels[sheet.sheetNo]),
      restore: keepNumbers(sheet),
    }))
    reconcile(model, options)
    // A sheet has its id only now.
    for (const { sheet, links: ofSheet, restore } of taken) {
      restore()
      links.set(sheet.id, ofSheet)
    }
  }
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer)
  return { workbook, links, date1904 }
}

function attribute(name: string, value: string | undefined): string {
  if (value === undefined) return ""
  const escaped = value
    // XML has no way to write the other control characters.
    // oxlint-disable-next-line no-control-regex
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replace(/[\t\n\r]/g, (space) => `&#${space.charCodeAt(0)};`)
  return ` ${name}="${escaped}"`
}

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

/** The file of `workbook`, whose cells hold no links, with those in `links`. */
export async function workbookBytes(
  workbook: ExcelJS.Workbook,
  links: LoadedWorkbook["links"],
): Promise<Uint8Array> {
  const steps = stepsOf(workbook)
  const addWorksheets = steps.addWorksheets.bind(steps)
  steps.addWorksheets = (zip, model) => {
    const xmlOf = new Map<string, string>()
    for (const sheet of model.worksheets) {
      const ofSheet = links.get(sheet.id) ?? []
      if (ofSheet.length === 0) continue
      xmlOf.set(
        `xl/worksheets/sheet${sheet.id}.xml`,
        linksXml(ofSheet, sheet.rels),
      )
      // Has ExcelJS write the element, in its place among the others.
      sheet.hyperlinks = [{ address: "A1" }]
    }
    const append: Zip["append"] = (data, options) => {
      const xml = xmlOf.get(options.name)
      zip.append(
        xml === undefined
          ? data
          : data.replace(/<hyperlinks>.*?<\/hyperlinks>/s, () => xml),
        options,
      )
    }
    return addWorksheets({ append }, model)
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
