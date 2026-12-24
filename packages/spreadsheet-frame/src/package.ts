/**
 * The files of an `.xlsx` as ExcelJS looks for them. It finds a sheet or the
 * comments only under the names Excel gives them, reads elements only without
 * a prefix, and gives up on a file with parts it does not know. So the parts
 * that are read are found here as the format says, by their relationships, and
 * put in a new package under those names; the others are left out.
 */
import JSZip from "jszip"

import { columnLetters, columnNumber } from "./formula.ts"
import {
  attributeOf,
  decodeXml,
  elementPattern,
  elementsIn,
  encodeXml,
  endOfCells,
  plain,
} from "./kept.ts"

const OFFICE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

export type SheetPackage = {
  /** The package for ExcelJS, whose sheets are empty: they are in `sheets`. */
  bytes: Uint8Array
  /** The XML of the sheets, by the number in their names. */
  sheets: ReadonlyMap<string, string>
  /** The styles of conditional formats, as `<dxf>` elements. */
  conditionStyles: string[]
  /** Whether dates are numbers of days since 1904-01-01. */
  date1904: boolean
}

/** What the elements read here are called, with the "strict" kind's names. */
const PREFIXES: Record<string, string> = {
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "",
  "http://purl.oclc.org/ooxml/spreadsheetml/main": "",
  "http://schemas.openxmlformats.org/package/2006/relationships": "",
  "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties":
    "",
  "http://purl.oclc.org/ooxml/officeDocument/extendedProperties": "",
  [OFFICE]: "r",
  "http://purl.oclc.org/ooxml/officeDocument/relationships": "r",
  "http://schemas.openxmlformats.org/drawingml/2006/main": "a",
  "http://purl.oclc.org/ooxml/drawingml/main": "a",
  "http://schemas.openxmlformats.org/package/2006/metadata/core-properties":
    "cp",
  "http://purl.org/dc/elements/1.1/": "dc",
  "http://purl.org/dc/terms/": "dcterms",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
  "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main": "x14",
  "http://schemas.microsoft.com/office/excel/2006/main": "xm",
}

/** A comment, an instruction, text as it is, a document type or a tag. */
const MARKUP =
  /<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[([^]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([^\s/>]+)((?:\s+[^\s=]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

type Scope = Record<string, string | undefined>

/** Whether elements are called what they are here, and quotes are `"`. */
function isPlain(xml: string): boolean {
  if (/<!|=\s*'|\s=|=\s+"/.test(xml)) return false
  for (const [, prefix = "", name = ""] of xml.matchAll(
    /\sxmlns(?::([^\s=]+))?="([^"]*)"/g,
  ))
    if (prefix !== (PREFIXES[name] ?? (prefix || undefined))) return false
  return true
}

/** `xml` with the usual prefixes and quotes, and without comments. */
function plainXml(xml: string): string {
  if (isPlain(xml)) return xml
  const open: { name: string; scope: Scope }[] = []
  return xml.replace(
    MARKUP,
    (_all, text, isEnd, tag: string, attributes: string, isEmpty) => {
      if (text !== undefined) return encodeXml(text)
      if (!tag) return ""
      if (isEnd) return `</${open.pop()?.name ?? tag}>`
      let scope = open.at(-1)?.scope ?? {}
      const pairs = [...attributes.matchAll(ATTRIBUTE)].map(
        ([, name = "", double, single]) =>
          [name, double ?? single ?? ""] as const,
      )
      for (const [name, value] of pairs) {
        const prefix = /^xmlns(?::(.*))?$/.exec(name)
        if (prefix) scope = { ...scope, [prefix[1] ?? ""]: decodeXml(value) }
      }
      const rename = (name: string, isAttribute = false) => {
        const colon = name.indexOf(":")
        if (colon < 0 && isAttribute) return name
        const usual = PREFIXES[scope[name.slice(0, Math.max(colon, 0))] ?? ""]
        if (usual === undefined) return name
        return (usual && `${usual}:`) + name.slice(colon + 1)
      }
      const name = rename(tag)
      if (!isEmpty) open.push({ name, scope })
      const written = pairs
        .filter(([each]) => !/^xmlns(:|$)/.test(each))
        .map(
          ([each, value]) =>
            ` ${rename(each, true)}="${value.replaceAll('"', "&quot;").replaceAll(">", "&gt;")}"`,
        )
      return `<${name}${written.join("")}${isEmpty}>`
    },
  )
}

/** The text of a file, in the encodings XML has to be read in. */
function decodeFile(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8"
  return new TextDecoder(encoding).decode(bytes)
}

/** The parts of a package, whose names ignore case. */
async function openPackage(bytes: Uint8Array) {
  const { files } = await JSZip.loadAsync(bytes)
  const parts = new Map(
    Object.values(files).map((file) => [
      file.name.replaceAll("\\", "/").replace(/^\/+/, "").toLowerCase(),
      file,
    ]),
  )
  const read = async (path: string | undefined) => {
    const file = path === undefined ? undefined : parts.get(path.toLowerCase())
    return file && decodeFile(await file.async("uint8array"))
  }
  return { read }
}

type Package = Awaited<ReturnType<typeof openPackage>>

type Relation = {
  id: string
  /** The last word of its kind: `worksheet`, `styles`, … */
  kind: string
  /** The address, or the path of the part in the package. */
  target: string
}

/** The path in the package that `target` is for the part at `from`. */
function pathOf(target: string, from: string): string {
  const path: string[] = []
  const start = target.startsWith("/") ? "" : from.replace(/[^/]*$/, "")
  for (const name of (start + target.trim()).split("/")) {
    if (name === "..") path.pop()
    else if (name && name !== ".") path.push(name)
  }
  try {
    return decodeURIComponent(path.join("/"))
  } catch {
    return path.join("/")
  }
}

/** What the part at `path` refers to (`""`: the package). */
async function relationsOf(
  { read }: Package,
  path: string,
): Promise<Relation[]> {
  const xml = await read(path.replace(/[^/]*$/, (name) => `_rels/${name}.rels`))
  return elementsIn(plainXml(xml ?? ""), "Relationship").map((element) => {
    const get = (name: string) => attributeOf(element, name) ?? ""
    const target = get("Target")
    const kind = get("Type").replace(/^.*\//, "")
    const isPart = get("TargetMode") !== "External" && kind !== "hyperlink"
    return {
      id: get("Id"),
      kind,
      target: isPart ? pathOf(target, path) : target,
    }
  })
}

type Written = { Id: string; Type: string; Target: string; Mode?: string }

const relationsXml = (relations: readonly Written[]) =>
  `<Relationships>${relations
    .map(
      ({ Id, Type, Target, Mode }) =>
        `<Relationship Id="${encodeXml(Id)}" Type="${OFFICE}/${Type}" Target="${encodeXml(Target)}"${Mode ? ` TargetMode="${Mode}"` : ""}/>`,
    )
    .join("")}</Relationships>`

const DAY = 24 * 60 * 60 * 1000

/** The number for a date or time as text (`2024-02-29T10:30:00`), if it is one. */
function numberOfDate(text: string, date1904: boolean): number | undefined {
  const match =
    /^(?:(\d{4})-(\d\d)-(\d\d))?(?:(?:^|T)(\d\d):(\d\d)(?::(\d\d(?:\.\d+)?))?)?Z?$/.exec(
      text.trim(),
    )
  if (!match || !match[0]) return undefined
  const [, year, month, day, hours = 0, minutes = 0, seconds = 0] = match
  const time =
    (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) / 86_400
  if (!year) return time
  const days =
    Date.UTC(Number(year), Number(month) - 1, Number(day)) / DAY + 25_569
  // Excel has a 29th of February in 1900.
  return time + (date1904 ? days - 1462 : days > 60 ? days : days - 1)
}

/** Cells that ExcelJS reads wrong, or not at all. */
const ODD_CELLS =
  /<(?:row|c)(?![^>]*\sr=")[\s/>]|<c\s[^>]*\bt="d"|<v>(?:true|false)<|&amp;(?:lt|gt|amp|apos|quot);|_x[0-9a-f]{4}_/i

/**
 * A sheet's cells, each with its place, which a file may leave out, and with
 * dates as numbers.
 */
function plainCells(xml: string, date1904: boolean): string {
  if (!ODD_CELLS.test(xml)) return xml
  let row = 0
  let column = 0
  return xml.replace(
    /<row(\s[^>]*|\/|)>|<c(\s(?:[^>]*[^/>])?|)(?:\/>|>([^]*?)<\/c>)/g,
    (all, ofRow: string | undefined, ofCell = "", content = "") => {
      if (ofRow !== undefined) {
        const at = attributeOf(all, "r")
        row = at ? Number(at) : row + 1
        column = 0
        return at ? all : all.replace("<row", `<row r="${row}"`)
      }
      const at = attributeOf(all, "r")
      column = at ? columnNumber(at.replace(/[^A-Z]/gi, "")) : column + 1
      const place = at ? "" : ` r="${columnLetters(column)}${row}"`
      const type = attributeOf(all, "t")
      let attributes: string = ofCell
      const escaped = /<([vt])(?:\s[^>]*)?>([^<]*_x[^<]*)<\/\1>/.exec(content)
      // ExcelJS reads such text as it is, unless it is in runs. That of a
      // formula is left to who reads its result.
      if (
        escaped &&
        /^(str|inlineStr)$/.test(type ?? "") &&
        !/<[fr][\s>/]/.test(content)
      ) {
        attributes = attributes.replace(/\st="str"/, ' t="inlineStr"')
        return `<c${place}${attributes}><is><r><t>${escaped[2]}</t></r></is></c>`
      }
      const value = content.replace(
        /<v>([^<]*)<\/v>/,
        (was: string, text: string) => {
          if (type === "b") return `<v>${/^(1|true)$/.test(text) ? 1 : 0}</v>`
          // ExcelJS decodes it twice.
          if (type === "str") return was.replaceAll("&amp;", "&amp;amp;")
          if (type !== "d") return was
          const number = numberOfDate(text, date1904)
          attributes = attributes.replace(
            /\st="d"/,
            number === undefined ? ' t="str"' : "",
          )
          return number === undefined ? was : `<v>${number}</v>`
        },
      )
      return `<c${place}${attributes}>${value}</c>`
    },
  )
}

/** The XML of a sheet, without what refers to parts that are left out. */
function plainSheet(xml: string, date1904: boolean): string {
  const start = Math.max(xml.search(/<sheetData[\s/>]/), 0)
  const end = Math.max(endOfCells(xml), start)
  const head = xml
    .slice(0, start)
    // ExcelJS knows only the numbers.
    .replace(
      /(\s(?:showGridLines|rightToLeft|fitToPage)=)"(true|false)"/g,
      (_all, name, value) => `${name}"${value === "true" ? 1 : 0}"`,
    )
  const after = ["drawing", "picture", "tableParts"].reduce(
    (text, name) => text.replace(elementPattern(name), ""),
    xml.slice(end),
  )
  return head + plainCells(xml.slice(start, end), date1904) + after
}

/** A theme that can do without the pictures it may refer to. */
const wholeTheme = (xml: string) =>
  xml
    .replaceAll(
      "http://purl.oclc.org/ooxml/drawingml/main",
      "http://schemas.openxmlformats.org/drawingml/2006/main",
    )
    .replace(
      /<a:blipFill[\s>][^]*?<\/a:blipFill>/g,
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
    )

/** The elements of a document's properties that are kept. */
const PROPERTIES =
  /<((?:dc:(?:title|subject|creator|description)|cp:(?:keywords|category)|dcterms:created|Company|Manager))(?:\s[^>]*)?>([^<]*)<\/\1>/g

const propertiesIn = (xml: string | undefined) =>
  [...plainXml(xml ?? "").matchAll(PROPERTIES)]
    .map(([, name, text]) => `<${name}>${text}</${name}>`)
    .join("")

const partOf = (relations: readonly Relation[], kind: string) =>
  relations.find((relation) => relation.kind === kind)?.target

/** Reads the package in `bytes`; throws when there is no workbook in it. */
export async function readPackage(bytes: Uint8Array): Promise<SheetPackage> {
  const source = await openPackage(bytes)
  const { read } = source
  const ofPackage = await relationsOf(source, "")
  const bookPath = partOf(ofPackage, "officeDocument") ?? "xl/workbook.xml"
  const bookFile = await read(bookPath)
  if (bookFile === undefined) throw new Error("The file has no workbook.")
  const book = plainXml(bookFile)
  const date1904 = /<workbookPr\s[^>]*\bdate1904="(?:1|true)"/.test(book)

  const files = new Map<string, string>([["xl/workbook.xml", book]])
  const sheets = new Map<string, string>()
  const ofBook = await relationsOf(source, bookPath)
  const written: Written[] = []
  const named = elementsIn(book, "sheet").map((tag) => attributeOf(tag, "r:id"))
  // Opened without one, the file would lose it with the next edit.
  if (named.some((name) => !ofBook.some(({ id }) => id === name)))
    throw new Error("The file does not say where a sheet is.")
  for (const { id, kind, target } of ofBook) {
    if (kind !== "worksheet" || !named.includes(id)) continue
    const xml = await read(target)
    if (xml === undefined) throw new Error(`The file has no ${target}.`)
    const number = `${sheets.size + 1}`
    const path = `worksheets/sheet${number}.xml`
    written.push({ Id: id, Type: kind, Target: path })
    sheets.set(number, plainSheet(plainXml(xml), date1904))
    files.set(`xl/${path}`, "")

    const relations: Written[] = []
    for (const each of await relationsOf(source, target)) {
      const { id: Id, kind: Type } = each
      if (Type === "hyperlink")
        relations.push({ Id, Type, Target: each.target, Mode: "External" })
      const comments = Type === "comments" ? await read(each.target) : undefined
      if (comments === undefined) continue
      files.set(`xl/comments${number}.xml`, plainXml(comments))
      relations.push({ Id, Type, Target: `../comments${number}.xml` })
    }
    if (relations.length > 0)
      files.set(
        `xl/worksheets/_rels/sheet${number}.xml.rels`,
        relationsXml(relations),
      )
  }
  files.set("xl/_rels/workbook.xml.rels", relationsXml(written))

  const styles = await read(partOf(ofBook, "styles"))
  let conditionStyles: string[] = []
  if (styles !== undefined) {
    const xml = plainXml(styles)
    const dxfs = elementsIn(xml, "dxfs")[0] ?? ""
    // They are named by their place, so none can go.
    conditionStyles = elementsIn(dxfs, "dxf").map(
      (dxf) => plain(dxf) ?? "<dxf/>",
    )
    files.set("xl/styles.xml", xml.replace(dxfs, ""))
  }
  const strings = await read(partOf(ofBook, "sharedStrings"))
  if (strings !== undefined)
    files.set(
      "xl/sharedStrings.xml",
      plainXml(strings).replace(/<extLst>[^]*<\/extLst>/, ""),
    )
  const theme = await read(partOf(ofBook, "theme"))
  if (theme !== undefined) files.set("xl/theme/theme1.xml", wholeTheme(theme))

  const core = propertiesIn(
    await read(partOf(ofPackage, "core-properties") ?? "docProps/core.xml"),
  )
  files.set("docProps/core.xml", `<coreProperties>${core}</coreProperties>`)
  const app = propertiesIn(
    await read(partOf(ofPackage, "extended-properties") ?? "docProps/app.xml"),
  )
  files.set("docProps/app.xml", `<Properties>${app}</Properties>`)

  const target = new JSZip()
  for (const [path, text] of files) target.file(path, text)
  return {
    bytes: await target.generateAsync({ type: "uint8array" }),
    sheets,
    conditionStyles,
    date1904,
  }
}
