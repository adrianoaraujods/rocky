/**
 * Formulas in a drawing. Each is an `image` element, so that any app shows it,
 * and has what it was made from in the element's `customData`, which Excalidraw
 * keeps in files and in what is copied:
 *
 *     "customData": {
 *       "rocky": { "formula": { "language": "latex", "source": "x^2" } }
 *     }
 *
 * `rocky` is for all that Rocky keeps with an element, each under a name of its
 * own. A formula in a language that is not known here is only a picture.
 */

/** What a formula in a drawing is made from. */
export type Formula = { language: "latex"; source: string }

/** A formula as a picture, `width` by `height` at its natural size. */
export type FormulaPicture = Formula & {
  /** An SVG whose `viewBox` is of that size. */
  dataURL: string
  width: number
  height: number
}

type Data = Record<string, unknown>

function asData(value: unknown): Data | undefined {
  return typeof value === "object" && value !== null
    ? (value as Data)
    : undefined
}

/** The formula an element is, if Rocky can edit it. The file may be anyone's. */
export function formulaOf(element: {
  type: string
  customData?: unknown
}): Formula | undefined {
  if (element.type !== "image") return undefined
  const formula = asData(asData(asData(element.customData)?.rocky)?.formula)
  return formula?.language === "latex" && typeof formula.source === "string"
    ? { language: "latex", source: formula.source }
    : undefined
}

/** An element's `customData` with the formula it is, and all else in it. */
export function withFormulaData(
  customData: unknown,
  { language, source }: Formula,
): Data {
  const data = asData(customData)
  return {
    ...data,
    rocky: { ...asData(data?.rocky), formula: { language, source } },
  }
}

/** The natural size of the picture at `dataURL`, when a formula's. */
function naturalSize(dataURL: string | undefined) {
  const text = /^data:image\/svg\+xml;base64,(.*)$/s.exec(dataURL ?? "")?.[1]
  if (!text) return undefined
  let svg: string
  try {
    svg = atob(text)
  } catch {
    return undefined
  }
  const box = /^[^>]*<svg[^>]*\sviewBox="([^"]*)"/.exec(svg)?.[1]
  const [, , width = 0, height = 0] = box?.split(/[\s,]+/).map(Number) ?? []
  return width > 0 && height > 0 ? { width, height } : undefined
}

type Placed = {
  x: number
  y: number
  width: number
  height: number
  angle: number
  /** The part of the picture that shows, in its own pixels. */
  crop?: {
    width: number
    height: number
    naturalWidth: number
    naturalHeight: number
  } | null
  customData?: unknown
}

/**
 * An element whose formula, seen in the picture at `before`, is now `picture`:
 * its letters are as large as they were, and its first corner stays where it
 * is, wherever a turn has put it.
 */
export function withFormula<Element extends Placed>(
  element: Element,
  picture: FormulaPicture,
  before: string | undefined,
): Element & { crop: null } {
  const old = naturalSize(before)
  const { crop } = element
  const wholeWidth = element.width * (crop ? crop.naturalWidth / crop.width : 1)
  const wholeHeight =
    element.height * (crop ? crop.naturalHeight / crop.height : 1)
  const scale = old
    ? Math.min(wholeWidth / old.width, wholeHeight / old.height)
    : wholeHeight / picture.height
  const width = picture.width * scale
  const height = picture.height * scale
  // An element turns around its middle.
  const dx = (width - element.width) / 2
  const dy = (height - element.height) / 2
  const cos = Math.cos(element.angle)
  const sin = Math.sin(element.angle)
  return {
    ...element,
    x: element.x + dx * cos - dy * sin - dx,
    y: element.y + dx * sin + dy * cos - dy,
    width,
    height,
    crop: null,
    customData: withFormulaData(element.customData, picture),
  }
}
