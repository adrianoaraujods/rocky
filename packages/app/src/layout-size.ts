import type { SidebarEdge } from "./layout.ts"

/**
 * How big zones and panels are (ADR-0028). A sidebar's size is in pixels
 * across its edge, so it stays put while the window resizes; a tile's size
 * is a weight among its siblings, so splits keep their proportions.
 *
 * What does not fit the window is taken from the sidebars first, then from
 * the middle, each down to its minimum, without changing the sizes the user
 * chose. The browser does so through flexbox; `fitted` gives the same sizes
 * for a layout that is not on screen. The rest are the minimums, and the
 * sizes a divider may set.
 */

/** The way a zone's sizes run: `x` for widths, `y` for heights. */
export type Axis = "x" | "y"

/** A size with the limits a divider keeps it in, all in the same unit. */
export type Span = { size: number; min: number; max: number }

/** A size in pixels that never takes more than a share of its container. */
type Minimum = { px: number; share: number }

/** How far one arrow key press moves a divider, and with Shift held. */
export const KEY_STEP = 16
export const KEY_STEP_LARGE = 64

export function edgeAxis(edge: SidebarEdge): Axis {
  return edge === "left" || edge === "right" ? "x" : "y"
}

/** The size a sidebar has until it is resized, and after a reset. */
export function defaultSidebarSize(edge: SidebarEdge): number {
  return edgeAxis(edge) === "x" ? 300 : 256
}

/** The least a sidebar may be. The shares keep room for all three zones. */
export function sidebarMinimum(edge: SidebarEdge, columns = 1): Minimum {
  return edgeAxis(edge) === "x"
    ? { px: 180 * Math.max(1, columns), share: 0.35 }
    : { px: 96, share: 0.3 }
}

/** The least the middle (the main zone, or the row it is in) may be. */
export function middleMinimum(axis: Axis): Minimum {
  return axis === "x" ? { px: 240, share: 0.3 } : { px: 160, share: 0.4 }
}

/** What the middle keeps while the sidebars can still give way. */
export function middleComfort(axis: Axis, columns = 1): number {
  return axis === "x" ? Math.max(240, 200 * columns) : 240
}

/** The least a tile may be beside `count - 1` others. */
export function panelMinimum(axis: Axis, count: number): Minimum {
  return { px: axis === "x" ? 160 : 96, share: 1 / Math.max(1, count) }
}

/** A minimum in a container of `total` pixels. */
export function minimumPx({ px, share }: Minimum, total: number): number {
  return Math.min(px, total * share)
}

/** The same minimum as a CSS length, so resizing the window needs no script. */
export function minimumCss({ px, share }: Minimum): string {
  return `min(${px}px, ${Number((share * 100).toFixed(4))}%)`
}

/** How much more a sidebar shrinks than the middle, for the same excess. */
export const SIDEBAR_SHRINK = 1000

/** One of the areas that share a length: CSS flexbox's terms, in pixels. */
export type FlexItem = {
  basis: number
  grow: number
  shrink: number
  min: number
}

/**
 * The sizes flexbox gives `items` in `total` pixels: its algorithm for
 * flexible lengths, with minimums and no maximums.
 * https://www.w3.org/TR/css-flexbox-1/#resolve-flexible-lengths
 */
export function fitted(items: readonly FlexItem[], total: number): number[] {
  const wanted = items.reduce(
    (sum, { basis, min }) => sum + Math.max(basis, min),
    0,
  )
  const growing = wanted < total
  const weigh = (item: FlexItem) =>
    growing ? item.grow : item.shrink * item.basis
  const sizes = items.map(({ basis, min }) => Math.max(basis, min))
  // An item that cannot change this way keeps its size; so does one that
  // meets its minimum, and the others then share again.
  const open = items.map(
    (item) => weigh(item) > 0 && (growing || item.basis >= item.min),
  )
  while (open.includes(true)) {
    const free =
      total -
      items.reduce((sum, item, i) => sum + (open[i] ? item.basis : sizes[i]), 0)
    const weight = items.reduce(
      (sum, item, i) => sum + (open[i] ? weigh(item) : 0),
      0,
    )
    let frozen = false
    for (const [i, item] of items.entries()) {
      if (!open[i]) continue
      const size = item.basis + (free * weigh(item)) / weight
      sizes[i] = Math.max(size, item.min)
      if (size < item.min) {
        open[i] = false
        frozen = true
      }
    }
    if (!frozen) break
  }
  return sizes
}

export function clampSpan(size: number, { min, max }: Span): number {
  return Math.max(min, Math.min(size, max))
}

/**
 * The limits of a sidebar `size` pixels wide beside a middle zone `middle`
 * pixels wide: it may take what the middle has above its comfortable size.
 * A size already outside the limits is itself the limit, so grabbing a
 * divider never moves it.
 */
export function sidebarSpan(
  edge: SidebarEdge,
  columns: number,
  measured: {
    size: number
    middle: number
    total: number
    middleColumns: number
  },
): Span {
  const { size, middle, total, middleColumns } = measured
  const comfort = middleComfort(edgeAxis(edge), middleColumns)
  return {
    size,
    min: Math.min(size, minimumPx(sidebarMinimum(edge, columns), total)),
    max: size + Math.max(0, middle - comfort),
  }
}

/** The limits of the panel before a divider: it trades with the one after. */
export function panelSpan(
  axis: Axis,
  sizes: readonly number[],
  before: number,
): Span {
  const total = sizes.reduce((sum, size) => sum + size, 0)
  const least = minimumPx(panelMinimum(axis, sizes.length), total)
  const size = sizes[before]
  const pair = size + sizes[before + 1]
  return {
    size,
    min: Math.min(size, least),
    max: Math.max(size, pair - least),
  }
}

/** The zone's sizes once the panel at `before` takes `size` of its pair. */
export function withPairSize(
  sizes: readonly number[],
  before: number,
  size: number,
): number[] {
  const next = [...sizes]
  next[before] = size
  next[before + 1] = sizes[before] + sizes[before + 1] - size
  return next
}

/**
 * Sizes as weights that average 1, the weight of a panel with no size of its
 * own: a panel added later gets an even share. Flexbox leaves a gap when
 * weights add up to less than 1, which these never do.
 */
export function toWeights(sizes: readonly number[]): number[] {
  const total = sizes.reduce((sum, size) => sum + size, 0)
  if (!(total > 0)) return sizes.map(() => 1)
  return sizes.map((size) => Number(((size / total) * sizes.length).toFixed(4)))
}

/**
 * The size a key press on a focused divider asks for, or undefined for a key
 * that is not the divider's. `direction` is 1 when the sized area is before
 * the divider (left or above) and -1 when it is after.
 */
export function keySize(
  key: string,
  shift: boolean,
  axis: Axis,
  direction: 1 | -1,
  span: Span,
): number | undefined {
  const step = shift ? KEY_STEP_LARGE : KEY_STEP
  const [less, more] =
    axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
  if (key === less) return clampSpan(span.size - step * direction, span)
  if (key === more) return clampSpan(span.size + step * direction, span)
  if (key === "Home") return span.min
  if (key === "End") return span.max
  return undefined
}

/** A saved size, or undefined for one no divider could have made. */
export function readSize(value: unknown, max: number): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= max
    ? value
    : undefined
}
