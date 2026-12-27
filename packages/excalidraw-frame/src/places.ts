import type { Size } from "./picture-file.ts"

/** The space between things put in a drawing together. */
const GAP = 24

/** The middle of each of `lengths`, one after the other, around `centre`. */
function middles(lengths: readonly number[], centre: number) {
  const all = lengths.reduce((sum, one) => sum + one + GAP, -GAP)
  let start = centre - all / 2
  return lengths.map((length) => {
    const at = start + length / 2
    start += length + GAP
    return at
  })
}

/**
 * Where the top left corner of each of `sizes` goes, in rows around `middle`,
 * so that none is over another.
 */
export function gridPlaces(
  sizes: readonly Size[],
  middle: { x: number; y: number },
): { x: number; y: number }[] {
  const columns = Math.ceil(Math.sqrt(sizes.length))
  const widths: number[] = []
  const heights: number[] = []
  for (const [index, { width, height }] of sizes.entries()) {
    const [column, row] = [index % columns, Math.floor(index / columns)]
    widths[column] = Math.max(widths[column] ?? 0, width)
    heights[row] = Math.max(heights[row] ?? 0, height)
  }
  const xs = middles(widths, middle.x)
  const ys = middles(heights, middle.y)
  return sizes.map(({ width, height }, index) => ({
    x: xs[index % columns]! - width / 2,
    y: ys[Math.floor(index / columns)]! - height / 2,
  }))
}
