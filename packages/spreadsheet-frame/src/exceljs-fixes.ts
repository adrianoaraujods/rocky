/**
 * Repairs ExcelJS where it reads or writes a part of an `.xlsx` as something
 * else. What does so is not in its interface, but an empty workbook that is
 * about to be written has one of each.
 */
import ExcelJS from "exceljs"

type Node = { attributes: Record<string, string | undefined> }
/** ExcelJS's class for one kind of element. */
type Xform = {
  model: unknown
  attr: string
  parseOpen(node: Node): boolean | void
  render(xml: unknown, model: string): void
}
type Font = { map: Record<"b" | "sz", { xform: Xform }> }
type Formats = {
  getDefaultFmtId(code: string): number | undefined
  getDefaultFmtCode(id: number): string | undefined
}
type Model = {
  styles: {
    map: {
      font: Font
      numFmt: Xform & { constructor: Formats }
      style: { map: { protection: Xform } }
    }
  }
  sharedStrings: { sharedStringXform: { map: { t: Xform } } }
}

/**
 * Number formats that files name without saying what they are, but ExcelJS
 * does not know. Excel shows them with the computer's own currency and order
 * of dates. They are not written the way files say formats, so that one a file
 * does say (`"$"`) is not taken for one of these.
 */
const FORMATS: Record<number, string> = {
  5: String.raw`\$#,##0_);\(\$#,##0\)`,
  6: String.raw`\$#,##0_);[Red]\(\$#,##0\)`,
  7: String.raw`\$#,##0.00_);\(\$#,##0.00\)`,
  8: String.raw`\$#,##0.00_);[Red]\(\$#,##0.00\)`,
  22: 'm/d/yy" "h:mm',
  41: String.raw`_(* #,##0_);_(* \(#,##0\);_(* "-"_);_(@_)`,
  42: String.raw`_(\$* #,##0_);_(\$* \(#,##0\);_(\$* "-"_);_(@_)`,
  43: String.raw`_(* #,##0.00_);_(* \(#,##0.00\);_(* "-"??_);_(@_)`,
  44: String.raw`_(\$* #,##0.00_);_(\$* \(#,##0.00\);_(\$* "-"??_);_(@_)`,
}
const FORMAT_IDS = new Map(
  Object.entries(FORMATS).map(([id, code]) => [code, Number(id)]),
)

/**
 * Text as an `.xlsx` has it: a character that XML cannot hold, or not without
 * changing it, by its number, and so what only looks like one.
 */
export function escapeText(text: string): string {
  return (
    text
      .replace(/_(?=x[0-9a-f]{4}_)/gi, "_x005F_")
      // oxlint-disable-next-line no-control-regex
      .replace(/[\0-\x08\x0b-\x1f\ufffe\uffff]/g, (character) => {
        const code = character.charCodeAt(0).toString(16).toUpperCase()
        return `_x${code.padStart(4, "0")}_`
      })
  )
}

/** The text that `escapeText` gives, or Excel. */
export const unescapeText = (text: string): string =>
  text.replace(/_x([0-9a-f]{4})_/gi, (_code, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )

const isOff = (value: string | undefined) => value === "0" || value === "false"

const prototypeOf = <T extends object>(object: T): T =>
  Object.getPrototypeOf(object)

let isFixed = false

/** Repairs ExcelJS, once. */
export function fixExcelJS(): void {
  if (isFixed) return
  isFixed = true
  const workbook = new ExcelJS.Workbook()
  const model = workbook.model as unknown as Model
  const { prepareModel } = workbook.xlsx as unknown as {
    prepareModel(model: Model, options: object): void
  }
  prepareModel.call(workbook.xlsx, model, {})
  const { font, numFmt, style } = model.styles.map

  // `<b val="0"/>` is not bold.
  const boolean = prototypeOf(font.map.b.xform)
  const openBoolean = boolean.parseOpen
  boolean.parseOpen = function (node) {
    const isOpen = openBoolean.call(this, node)
    if (this.model && isOff(node.attributes[this.attr])) this.model = false
    return isOpen
  }
  // A font's size can be 10.5.
  const integer = prototypeOf(font.map.sz.xform)
  const openInteger = integer.parseOpen
  integer.parseOpen = function (node) {
    const isOpen = openInteger.call(this, node)
    if (isOpen && this.attr) this.model = Number(node.attributes[this.attr])
    return isOpen
  }
  // It read only `0` and `1`.
  prototypeOf(style.map.protection).parseOpen = function ({ attributes }) {
    const locked = !isOff(attributes.locked)
    const hidden = !isOff(attributes.hidden ?? "0")
    this.model = !locked || hidden ? { locked, hidden } : null
  }
  // It took the `\` off: `0\h` became a number of hours.
  prototypeOf(numFmt).parseOpen = function ({ attributes }) {
    this.model = {
      id: Number(attributes.numFmtId),
      formatCode: attributes.formatCode ?? "General",
    }
    return true
  }
  const formats = numFmt.constructor
  const { getDefaultFmtId, getDefaultFmtCode } = formats
  formats.getDefaultFmtId = (code) =>
    FORMAT_IDS.get(code) ?? getDefaultFmtId(code)
  formats.getDefaultFmtCode = (id) => FORMATS[id] ?? getDefaultFmtCode(id)

  const text = prototypeOf(model.sharedStrings.sharedStringXform.map.t)
  const { render } = text
  text.render = function (xml, value) {
    render.call(this, xml, escapeText(value))
  }
}
