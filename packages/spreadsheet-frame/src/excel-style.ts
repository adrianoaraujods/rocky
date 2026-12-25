/**
 * The styles of an `.xlsx` as the workbook model has them, and back. A cell
 * keeps the style the file had, of which only what the user changed is written
 * anew: a style holds more than is shown (a theme's colour, an indent, a
 * gradient).
 */
import type ExcelJS from "exceljs"

import {
  BORDER_STYLES,
  type BorderStyle,
  type Borders,
  type CellStyle,
  type DefaultFont,
  type TextRun,
} from "./workbook.ts"

export type ExcelStyle = Partial<ExcelJS.Style>

/** ExcelJS's types leave out the colours of the old palette. */
export type ExcelColor = Partial<ExcelJS.Color> & {
  indexed?: number
  tint?: number
}

/**
 * Whether text of this colour has none of its own. Beside black, that is what
 * Univer gives text it styles, and text whose colour is reset.
 */
export const isPlainColor = (color: string): boolean =>
  color === "#000000" || color === "#1b1c1f"

/** The font of a cell without a style, when a file does not say. */
export const EXCEL_FONT: DefaultFont = { name: "Calibri", size: 11 }

/** Excel's palette, from colour 8; the first 8 are the same as the next. */
const INDEXED =
  "000000ffffffff000000ff000000ffffff00ff00ff00ffff800000008000000080808000800080008080c0c0c08080809999ff993366ffffccccffff660066ff80800066ccccccff000080ff00ffffff0000ffff8000808000000080800000ff00ccffccffffccffccffff9999ccffff99cccc99ffffcc993366ff33cccc99cc00ffcc00ff9900ff6600666699969696003366339966003300333300993300993366333399333333"

/** The colours of a theme, in the order a file's numbers have them. */
const THEME = [
  ["lt1", "ffffff"],
  ["dk1", "000000"],
  ["lt2", "e7e6e6"],
  ["dk2", "44546a"],
  ["accent1", "4472c4"],
  ["accent2", "ed7d31"],
  ["accent3", "a5a5a5"],
  ["accent4", "ffc000"],
  ["accent5", "5b9bd5"],
  ["accent6", "70ad47"],
  ["hlink", "0563c1"],
  ["folHlink", "954f72"],
] as const

/** The colours in a theme's file, as `rrggbb`. */
export function themeColors(theme: string | undefined): string[] {
  return THEME.map(([name, usual]) => {
    const color = new RegExp(
      String.raw`<a:${name}>\s*<a:(?:srgbClr val|sysClr [^>]*lastClr)="([0-9a-f]{6})"`,
      "i",
    ).exec(theme ?? "")
    return (color?.[1] ?? usual).toLowerCase()
  })
}

/** How far apart the parts of a colour as light as this can be. */
const chromaAt = (light: number) => 1 - Math.abs(2 * light - 1)

/** `rrggbb` lighter (`tint` up to 1) or darker (down to -1), as Excel does it. */
function tinted(color: string, tint: number): string {
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map(
    (at) => Number.parseInt(color.slice(at, at + 2), 16) / 255,
  )
  const most = Math.max(red, green, blue)
  const least = Math.min(red, green, blue)
  const light = (most + least) / 2
  const now = tint < 0 ? light * (1 + tint) : light * (1 - tint) + tint
  // The same hue and saturation: all parts keep their place around the light.
  const range = chromaAt(light)
  const scale = range === 0 ? 0 : chromaAt(now) / range
  return [red, green, blue]
    .map((part) =>
      Math.round(Math.min(1, Math.max(0, now + (part - light) * scale)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
}

/** A colour as `#rrggbb`, or nothing for one a file leaves to Excel. */
export function hexOf(
  color: ExcelColor | undefined,
  theme: readonly string[],
): string | undefined {
  if (!color) return undefined
  // ExcelJS gives `AARRGGBB`.
  if (color.argb)
    return /^[0-9a-f]{8}$/i.test(color.argb)
      ? `#${color.argb.slice(2).toLowerCase()}`
      : undefined
  if (color.theme !== undefined) {
    const base = theme[color.theme]
    return base && `#${tinted(base, color.tint ?? 0)}`
  }
  if (color.indexed === undefined) return undefined
  const at = (color.indexed < 8 ? color.indexed : color.indexed - 8) * 6
  const indexed = INDEXED.slice(at, at + 6)
  return indexed ? `#${indexed}` : undefined
}

export function argbOf(hex: string): ExcelColor {
  return { argb: `FF${hex.slice(1).toUpperCase()}` }
}

const SIDES = ["top", "right", "bottom", "left"] as const

function bordersOf(
  border: Partial<ExcelJS.Borders> | undefined,
  theme: readonly string[],
): Borders | undefined {
  const borders: Borders = {}
  for (const side of SIDES) {
    const { style, color } = border?.[side] ?? {}
    if (style && BORDER_STYLES.includes(style as BorderStyle))
      borders[side] = {
        style: style as BorderStyle,
        color: hexOf(color, theme) ?? "#000000",
      }
  }
  return Object.keys(borders).length > 0 ? borders : undefined
}

/** What is shown of a style. */
export function styleFromExcel(
  { font, fill, alignment, border, numFmt }: ExcelStyle,
  theme: readonly string[],
  usual: DefaultFont,
): CellStyle | undefined {
  const style: CellStyle = {}
  if (font?.bold) style.bold = true
  if (font?.italic) style.italic = true
  if (font?.underline && font.underline !== "none") style.underline = true
  if (font?.strike) style.strike = true
  const text = hexOf(font?.color, theme)
  if (text && !isPlainColor(text)) style.color = text
  if (font?.name && font.name !== usual.name) style.font = font.name
  if (font?.size && font.size !== usual.size) style.size = font.size
  if (fill?.type === "pattern" && fill.pattern === "solid") {
    const background = hexOf(fill.fgColor, theme)
    if (background && background !== "#ffffff") style.fill = background
  }
  const align = alignment?.horizontal
  if (align === "left" || align === "center" || align === "right")
    style.align = align
  const vertical = alignment?.vertical
  if (vertical === "top" || vertical === "middle")
    style.verticalAlign = vertical
  if (alignment?.wrapText) style.wrap = true
  const borders = bordersOf(border, theme)
  if (borders) style.borders = borders
  if (numFmt && numFmt !== "General") style.numberFormat = numFmt
  return Object.keys(style).length > 0 ? style : undefined
}

function isSame(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** `object` with `changes`, less what they set to nothing. */
function withChanges<T extends object>(
  object: T | undefined,
  changes: Partial<Record<keyof T, unknown>>,
): T {
  return Object.fromEntries(
    Object.entries({ ...object, ...changes }).filter(
      ([, value]) => value !== undefined,
    ),
  ) as T
}

/** What of a style is about its font. */
const FONT_KEYS = [
  "bold",
  "italic",
  "underline",
  "strike",
  "color",
  "size",
  "font",
] as const

export type FontChanges = Partial<Record<keyof ExcelJS.Font, unknown>>

/** What `style` changes in a font that is shown as `before`; nothing if it does not. */
function changesOf(
  style: CellStyle,
  before: CellStyle,
  usual: DefaultFont,
): FontChanges | undefined {
  const keys = FONT_KEYS.filter((key) => style[key] !== before[key])
  if (keys.length === 0) return undefined
  const font: FontChanges = {}
  for (const key of keys) {
    if (key === "color") font.color = style.color && argbOf(style.color)
    else if (key === "size") font.size = style.size ?? usual.size
    else if (key === "font")
      Object.assign(font, {
        name: style.font ?? usual.name,
        // What the other font was, and how the theme calls it.
        family: undefined,
        charset: undefined,
        scheme: undefined,
      })
    else font[key] = style[key]
  }
  return font
}

/** `runs` with a change to all of their cell's text. */
export function withFont(
  runs: readonly TextRun[],
  changes: FontChanges | undefined,
): TextRun[] {
  return changes
    ? runs.map((run) => ({ ...run, font: withChanges(run.font, changes) }))
    : [...runs]
}

/**
 * The style for a file: `base`, the one it had, with what is no longer as
 * shown, and what of that is about the font.
 */
export function styleToExcel(
  style: CellStyle,
  base: ExcelStyle,
  theme: readonly string[],
  usual: DefaultFont,
): { style: ExcelStyle; font?: FontChanges } {
  const before = styleFromExcel(base, theme, usual) ?? {}
  const isChanged = (key: keyof CellStyle) => !isSame(style[key], before[key])
  const result: ExcelStyle = { ...base }

  const font = changesOf(style, before, usual)
  if (font)
    result.font = withChanges<Partial<ExcelJS.Font>>(base.font ?? usual, font)

  if (isChanged("fill")) {
    if (style.fill)
      result.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: argbOf(style.fill),
      }
    else delete result.fill
  }

  const alignment: Partial<Record<keyof ExcelJS.Alignment, unknown>> = {}
  if (isChanged("align")) alignment.horizontal = style.align
  if (isChanged("verticalAlign")) alignment.vertical = style.verticalAlign
  if (isChanged("wrap")) alignment.wrapText = style.wrap
  if (Object.keys(alignment).length > 0)
    result.alignment = withChanges(base.alignment, alignment)

  if (isChanged("borders")) {
    const borders: Partial<Record<keyof ExcelJS.Borders, unknown>> = {}
    for (const side of SIDES) {
      const now = style.borders?.[side]
      if (!isSame(now, before.borders?.[side]))
        borders[side] = now && { style: now.style, color: argbOf(now.color) }
    }
    result.border = withChanges(base.border, borders)
  }

  if (isChanged("numberFormat")) {
    if (style.numberFormat) result.numFmt = style.numberFormat
    else delete result.numFmt
  }
  return { style: result, ...(font ? { font } : {}) }
}
