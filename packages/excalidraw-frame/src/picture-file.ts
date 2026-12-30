/**
 * Pictures in a drawing that came from a file of the vault. The drawing keeps a
 * copy, so that any app shows it, and the file's path in the `customData` of
 * the `image` element, beside what is there of formulas (`formula.ts`):
 *
 *     "customData": {
 *       "rocky": { "file": "/Images/Rome.png" }
 *     }
 *
 * It is always a path from the vault's root, written as it is, with a slash
 * ahead. The vault core counts it as a link (`drawing.rs`), so that it follows
 * the file. The page never reads the file: the app does, and gives it the
 * picture (`VaultPicture`), which takes the place of the copy.
 */

/** A picture as it is in the vault now. */
export type VaultPicture = {
  /** The path as the drawing has it. */
  file: string
  dataURL: string
}

/**
 * The most that the copies in a drawing may take, as text. Each save writes all
 * of them, and Rocky's server takes 64 MB at a time.
 */
export const MOST_COPIES = 48 * 1024 * 1024

export type Size = { width: number; height: number }

/** The part of a picture that shows, in the picture's own pixels. */
type Crop = Size & {
  x: number
  y: number
  naturalWidth: number
  naturalHeight: number
}

type Box = Size & { x: number; y: number; crop?: Crop | null }

type Data = Record<string, unknown>

function asData(value: unknown): Data | undefined {
  return typeof value === "object" && value !== null
    ? (value as Data)
    : undefined
}

/** The vault file a picture came from, if any. The drawing may be anyone's. */
export function pictureFileOf(element: {
  type?: unknown
  customData?: unknown
}): string | undefined {
  if (element.type !== "image") return undefined
  const file = asData(asData(element.customData)?.rocky)?.file
  return typeof file === "string" && file.startsWith("/") ? file : undefined
}

/** An element's `customData` with the file it came from, and all else in it. */
export function withPictureFile(customData: unknown, file: string): Data {
  const data = asData(customData)
  return { ...data, rocky: { ...asData(data?.rocky), file } }
}

/** The vault files that the pictures in a drawing's text came from. */
export function connectedFiles(text: string): string[] {
  // Most have none, and a large drawing takes a while to read.
  if (!text.includes("rocky")) return []
  let elements: unknown
  try {
    elements = asData(JSON.parse(text))?.elements
  } catch {
    return []
  }
  if (!Array.isArray(elements)) return []
  const files = elements.flatMap((element) =>
    asData(element) && element.isDeleted !== true
      ? (pictureFileOf(element) ?? [])
      : [],
  )
  return [...new Set(files)]
}

/**
 * Whether two sizes have the same proportions, but for the pixel that is
 * rounded away in a smaller copy.
 */
export function sameProportions(one: Size, other: Size): boolean {
  const off = (a: Size, b: Size) =>
    Math.abs((a.width * b.height) / b.width - a.height)
  return (
    one.width > 0 &&
    other.width > 0 &&
    (off(one, other) <= 0.5 || off(other, one) <= 0.5)
  )
}

/**
 * The place, size and crop of an element whose picture was of size `before` and
 * is of size `now`. All stay with the same proportions. With others the picture
 * would be stretched, so it is whole, around the same middle, and covers as much
 * of the drawing as before: one that changes back has its old size again.
 */
export function refitted<Element extends Box>(
  element: Element,
  before: Size | undefined,
  now: Size,
): Element {
  const { crop } = element
  const natural = crop
    ? { width: crop.naturalWidth, height: crop.naturalHeight }
    : (before ?? element)
  if (sameProportions(natural, now)) {
    if (!crop) return element
    const across = now.width / natural.width
    const down = now.height / natural.height
    return {
      ...element,
      crop: {
        x: crop.x * across,
        y: crop.y * down,
        width: crop.width * across,
        height: crop.height * down,
        naturalWidth: now.width,
        naturalHeight: now.height,
      },
    }
  }
  const scale = Math.sqrt(
    (element.width * element.height) / (now.width * now.height),
  )
  const width = now.width * scale
  const height = now.height * scale
  return {
    ...element,
    x: element.x + (element.width - width) / 2,
    y: element.y + (element.height - height) / 2,
    width,
    height,
    crop: null,
  }
}
