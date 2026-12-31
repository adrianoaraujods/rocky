import type { PointerEvent as ReactPointerEvent } from "react"

import type { Point } from "./tab-drop.ts"

// Rocky: a drag inside the app, of a tab (issue #83, ADR-0028), a property or an item
// of a folder.
// It uses pointer events with capture, not HTML5 drag and drop: that one is
// unreliable in WebKitGTK, and a sandboxed frame or a PDF would swallow its
// events.

/** How far a mouse moves before a press becomes a drag, in pixels. */
const THRESHOLD = 5
/** How long a finger rests before it drags instead of scrolling. */
const LONG_PRESS = 300
/** How far a finger may slip during that time. */
const SLIP = 8

export type PointerDrag = {
  /** The press became a drag, at `point`. False ends it. */
  begin: (point: Point) => boolean
  /** The pointer is at `point`. False ends the drag. */
  move: (point: Point) => boolean
  /**
   * Called in every frame of the drag, for what moves under a pointer that
   * rests. False ends the drag.
   */
  tick: () => boolean
  /**
   * Whether the drag goes on as the window loses the focus, which it can by the
   * pointer leaving it.
   */
  outlastsBlur?: () => boolean
  /** The drag is over, dropped or not; what it showed goes. */
  end: () => void
  /**
   * After `end`: the pointer was let go, and the last `move` allowed it.
   * `held` is a finger that never went anywhere, and `at` where it was.
   */
  drop: (held: boolean, at: Point) => void
}

/**
 * Keeps the click that ends a drag from also activating what was dragged,
 * however the drag ended: Escape leaves the button down, and its click comes
 * later. Each drag has listeners of its own, as the next one can start before
 * this one's timer has run.
 */
function swallowNextClick() {
  const listeners = new AbortController()
  const stop = () => listeners.abort()
  const listen = { signal: listeners.signal, capture: true }
  window.addEventListener(
    "click",
    (event) => {
      event.preventDefault()
      event.stopPropagation()
    },
    listen,
  )
  window.addEventListener("pointerup", () => setTimeout(stop, 0), listen)
  window.addEventListener("pointerdown", stop, listen)
}

/**
 * Watches the press `event` on what can be dragged. A mouse drags once it
 * moves, a finger once it has rested: one that moves first scrolls. Gives what
 * ends the press or drag, and calls `over` once it has ended. Nothing for a
 * second finger or button, which never starts one.
 */
export function watchPress(
  event: ReactPointerEvent<HTMLElement>,
  drag: PointerDrag,
  over: () => void,
): (() => void) | undefined {
  if (!event.isPrimary || event.button !== 0) return undefined
  const source = event.currentTarget
  const id = event.pointerId
  const start = { x: event.clientX, y: event.clientY }
  const finger = /touch|pen/.test(event.pointerType)
  const listeners = new AbortController()
  let dragging = false
  let slipped = false
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const finish = () => {
    if (listeners.signal.aborted) return
    listeners.abort()
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    over()
    if (!dragging) return
    dragging = false
    if (source.hasPointerCapture?.(id)) source.releasePointerCapture(id)
    drag.end()
  }

  const tick = () => {
    if (drag.tick()) frame = requestAnimationFrame(tick)
    else finish()
  }

  const begin = (point: Point) => {
    dragging = true
    source.setPointerCapture?.(id)
    swallowNextClick()
    if (drag.begin(point)) frame = requestAnimationFrame(tick)
    else finish()
  }

  const listen = { signal: listeners.signal, capture: true }
  window.addEventListener(
    "pointermove",
    (move) => {
      if (move.pointerId !== id) return
      const point = { x: move.clientX, y: move.clientY }
      const far = Math.hypot(point.x - start.x, point.y - start.y)
      slipped ||= far > SLIP
      // The button went up where no event reached the page.
      if (!finger && move.buttons === 0) finish()
      else if (dragging) {
        if (!drag.move(point)) finish()
      } else if (finger) {
        // A finger that moves first is scrolling.
        if (far > SLIP) finish()
      } else if (far >= THRESHOLD) begin(point)
    },
    listen,
  )
  window.addEventListener(
    "pointerup",
    (up) => {
      if (up.pointerId !== id) return
      const point = { x: up.clientX, y: up.clientY }
      const dropped = dragging && drag.move(point)
      finish()
      if (dropped) drag.drop(finger && !slipped, point)
    },
    listen,
  )
  window.addEventListener(
    "pointercancel",
    (cancel) => {
      if (cancel.pointerId === id) finish()
    },
    listen,
  )
  window.addEventListener(
    "blur",
    () => {
      if (!dragging || !drag.outlastsBlur?.()) finish()
    },
    { signal: listeners.signal },
  )
  window.addEventListener(
    "keydown",
    (key) => {
      if (!dragging || key.key !== "Escape") return
      key.preventDefault()
      key.stopPropagation()
      finish()
    },
    listen,
  )
  if (finger) {
    timer = setTimeout(() => begin(start), LONG_PRESS)
    // Once it drags, the finger must not also scroll the page or open the menu
    // a long press gives.
    window.addEventListener(
      "touchmove",
      (touch) => {
        if (dragging) touch.preventDefault()
      },
      { ...listen, passive: false },
    )
    window.addEventListener(
      "contextmenu",
      (menu) => menu.preventDefault(),
      listen,
    )
  }
  return finish
}
