import type { ICellData, ITextRun, ITextStyle } from "@univerjs/presets"

import { isPlainColor } from "./excel-style.ts"

/** Whether two parts of a style, such as fonts or colours, are the same. */
const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * A cell just typed in, as plain text if all of it looks the same.
 *
 * In a sheet with a font of its own, Univer gives that font to every character
 * typed but the first. It then takes the text for one of several looks (rich
 * text), and never sees that it is `TRUE`, or `#N/A`. It does the same with
 * text typed after what a cell has, which gets a colour.
 */
export function withPlainText(cell: ICellData): ICellData {
  const body = cell.p?.body
  if (!body || (body.paragraphs?.length ?? 0) > 1) return cell
  if (
    body.customBlocks?.length ||
    body.customRanges?.length ||
    body.tables?.length ||
    body.paragraphs?.some(({ bullet }) => bullet)
  )
    return cell
  const text = body.dataStream.replace(/\r\n$/, "")
  if (text === "" || /[\r\n]/.test(text)) return cell

  // What a run leaves out is as in the rest of the cell.
  const usual: ITextStyle = cell.p?.documentStyle.textStyle ?? {}
  const looks = looksOf(body.textRuns ?? [], text.length).map(
    (look): ITextStyle => {
      // The colour Univer gives to what is typed is none of the user's.
      const color = look.cl?.rgb?.toLowerCase()
      if (!color || !isPlainColor(color) || usual.cl) return look
      const { cl: _color, ...own } = look
      return own
    },
  )
  const own: Record<string, unknown> = {}
  const keys = new Set(looks.flatMap((look) => Object.keys(look)))
  for (const key of keys as Set<keyof ITextStyle>) {
    const values = looks.map((look) => look[key] ?? usual[key])
    if (!values.every((value) => isSame(value, values[0]))) return cell
    // Raised or lowered text is not a style a whole cell can have.
    if (key === "va" && values[0]) return cell
    if (isSame(values[0], usual[key])) continue
    own[key] = values[0]
  }
  const plain: ICellData = { ...cell, v: cell.v ?? text, p: null }
  if (Object.keys(own).length > 0) plain.s = own
  return plain
}

/** The style of each part of a text of `length`, those without a run too. */
function looksOf(runs: ITextRun[], length: number): ITextStyle[] {
  const looks: ITextStyle[] = []
  let at = 0
  for (const { st, ed, ts } of runs) {
    if (st >= length) break
    if (st > at) looks.push({})
    looks.push(ts ?? {})
    at = Math.max(at, ed)
  }
  if (at < length) looks.push({})
  return looks
}
