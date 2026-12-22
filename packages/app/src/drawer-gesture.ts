import type { SidebarEdge } from "./layout.ts"

// The arithmetic of a drawer that follows a finger (ADR-0028: on a phone each
// sidebar is a drawer from its edge). Pure: `use-drawer.ts` feeds it touches.

export interface Point {
  x: number
  y: number
}

/** A touch at a moment, in milliseconds. */
export interface Sample extends Point {
  at: number
}

/**
 * How far from each edge a swipe that opens its drawer may start. The bottom
 * one is thin because notes scroll there; the top one is the app's header.
 */
const EDGE_ZONE: Record<SidebarEdge, number> = {
  left: 32,
  right: 32,
  top: 48,
  bottom: 24,
}

/** How far a finger moves before its direction is trusted. */
const SLOP = 8
/** A finger that rests this long first is dragging a tab or selecting text. */
export const HOLD = 300
/** From this speed (px/ms) a flick decides, however far the drawer is. */
const FLICK = 0.4
/** Speed is measured over the last moments, so a pause cancels a flick. */
const VELOCITY_WINDOW = 80

const MIN_DURATION = 120
export const MAX_DURATION = 250

/** How far `to` is from `from` in the direction that opens the drawer. */
export function opening(edge: SidebarEdge, from: Point, to: Point): number {
  switch (edge) {
    case "left":
      return to.x - from.x
    case "right":
      return from.x - to.x
    case "top":
      return to.y - from.y
    case "bottom":
      return from.y - to.y
  }
}

export function inEdgeZone(
  edge: SidebarEdge,
  point: Point,
  window: { width: number; height: number },
): boolean {
  const depth = {
    left: point.x,
    right: window.width - point.x,
    top: point.y,
    bottom: window.height - point.y,
  }[edge]
  return depth <= EDGE_ZONE[edge]
}

/**
 * Whether a finger is moving the drawer: undecided until it has moved, then
 * `claim` when it goes the drawer's way more than across it.
 */
export function intent(
  edge: SidebarEdge,
  opens: boolean,
  from: Sample,
  to: Sample,
): "wait" | "claim" | "leave" {
  const dx = Math.abs(to.x - from.x)
  const dy = Math.abs(to.y - from.y)
  if (Math.hypot(dx, dy) < SLOP) return "wait"
  if (to.at - from.at > HOLD) return "leave"
  const along = edge === "left" || edge === "right" ? dx > dy : dy > dx
  const ways = opening(edge, from, to) * (opens ? 1 : -1)
  return along && ways > 0 ? "claim" : "leave"
}

/** Speed towards open in px/ms, from the last samples of a drag. */
export function velocity(
  edge: SidebarEdge,
  samples: readonly Sample[],
  now: number,
): number {
  const recent = samples.filter(({ at }) => now - at <= VELOCITY_WINDOW)
  const first = recent[0]
  const last = recent.at(-1)
  if (!first || !last || last.at === first.at) return 0
  return opening(edge, first, last) / (last.at - first.at)
}

/** Whether a drawer let go with `shown` of `size` pixels in view opens. */
export function settlesOpen(
  shown: number,
  size: number,
  speed: number,
): boolean {
  return Math.abs(speed) >= FLICK ? speed > 0 : shown > size / 2
}

/** How long the rest of the way takes: as fast as the finger was, in bounds. */
export function settleDuration(distance: number, speed: number): number {
  if (speed === 0) return MAX_DURATION
  const duration = Math.abs(distance / speed)
  return Math.round(Math.min(MAX_DURATION, Math.max(MIN_DURATION, duration)))
}

/** The transform of a drawer with the fraction `shown` of it in view. */
export function drawerTransform(edge: SidebarEdge, shown: number): string {
  if (shown >= 1) return "none"
  const away = (1 - shown) * 100 * (edge === "left" || edge === "top" ? -1 : 1)
  return edge === "left" || edge === "right"
    ? `translate3d(${away}%, 0, 0)`
    : `translate3d(0, ${away}%, 0)`
}
