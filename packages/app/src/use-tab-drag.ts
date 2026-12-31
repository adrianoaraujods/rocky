import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"

import {
  layoutPanels,
  type LayoutState,
  type Tab,
  type ToolDefault,
} from "./layout.ts"
import {
  type DropGeometry,
  type DropResult,
  type DropTarget,
  type Point,
  resolveDrop,
  sameDrop,
} from "./tab-drop.ts"

// Rocky: the gesture that drags a tab (issue #83, ADR-0028). It uses pointer
// events with capture, not HTML5 drag and drop: that one is unreliable in
// WebKitGTK, and a sandboxed frame or a PDF would swallow its events.

/** How far a mouse moves before a press becomes a drag, in pixels. */
const THRESHOLD = 5
/** How long a finger rests on a tab before it drags instead of scrolling. */
const LONG_PRESS = 300
/** How far a finger may slip during that time. */
const SLIP = 8
/** How near a strip's end the pointer scrolls it, and how fast at most. */
const SCROLL_ZONE = 32
const SCROLL_SPEED = 10

/** How far from the pointer the dragged tab's card is. */
const GHOST_GAP = 12

/** A tab being dragged, and where it would land. */
export interface TabDrag {
  tab: Tab
  result: DropResult
}

export interface TabDragOptions {
  state: LayoutState
  tools: readonly ToolDefault[]
  /** Measures the window as it is now; undefined when there is none. */
  measure: () => DropGeometry | undefined
  /** The tab was let go over a target. */
  onDrop: (target: DropTarget, tab: Tab) => void
}

export interface TabDragHandle {
  /** The drag in progress, once it has moved far enough to be one. */
  drag: TabDrag | undefined
  /** Starts watching a press on a tab. */
  press: (event: ReactPointerEvent<HTMLElement>, tabId: string) => void
  /** The element that follows the pointer. */
  ghost: RefObject<HTMLDivElement | null>
  /** Puts the ghost at the pointer; for when it is first drawn. */
  placeGhost: () => void
}

/** Scrolls the strip under the pointer when it is near an end that hides tabs. */
export function scrollStrip(point: Point): boolean {
  for (const strip of document.querySelectorAll<HTMLElement>("[data-strip]")) {
    const box = strip.getBoundingClientRect()
    if (
      point.x < box.left ||
      point.x >= box.right ||
      point.y < box.top ||
      point.y >= box.bottom
    ) {
      continue
    }
    const list = strip.querySelector<HTMLElement>('[role="tablist"]')
    if (!list) return false
    const vertical = list.getAttribute("aria-orientation") === "vertical"
    const view = list.getBoundingClientRect()
    const start = vertical ? point.y - view.top : point.x - view.left
    const end = vertical ? view.bottom - point.y : view.right - point.x
    // Past the end counts as at it: the strip is longer than its tabs' view.
    const near = Math.max(0, Math.min(start, end))
    if (near >= SCROLL_ZONE) return false
    const step =
      Math.ceil((1 - near / SCROLL_ZONE) * SCROLL_SPEED) *
      (start < end ? -1 : 1)
    const was = vertical ? list.scrollTop : list.scrollLeft
    if (vertical) list.scrollTop = was + step
    else list.scrollLeft = was + step
    return (vertical ? list.scrollTop : list.scrollLeft) !== was
  }
  return false
}

/**
 * Puts the ghost `element` at `point`, with its card `gap` below the pointer
 * and to its right, or on the other side where the window would cut it off.
 */
export function placeCard(
  element: HTMLElement | null,
  { x, y }: Point,
  gap = GHOST_GAP,
) {
  if (!element) return
  element.style.transform = `translate3d(${x}px, ${y}px, 0)`
  const card = element.firstElementChild
  if (!(card instanceof HTMLElement)) return
  const flipX = x + GHOST_GAP + card.offsetWidth > window.innerWidth
  const flipY = y + gap + card.offsetHeight > window.innerHeight
  card.style.left = `${flipX ? -GHOST_GAP - card.offsetWidth : GHOST_GAP}px`
  card.style.top = `${flipY ? -GHOST_GAP - card.offsetHeight : gap}px`
}

function swallow(event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
}

/**
 * Keeps the click that ends a drag from also activating the tab, however the
 * drag ended: Escape leaves the button down, and its click comes later.
 */
function swallowNextClick() {
  const stop = () => {
    window.removeEventListener("click", swallow, true)
    window.removeEventListener("pointerup", released, true)
    window.removeEventListener("pointerdown", stop, true)
  }
  const released = () => setTimeout(stop, 0)
  window.addEventListener("click", swallow, true)
  window.addEventListener("pointerup", released, true)
  window.addEventListener("pointerdown", stop, true)
}

export function useTabDrag(options: TabDragOptions): TabDragHandle {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })
  const [drag, setDrag] = useState<TabDrag>()
  const ghost = useRef<HTMLDivElement>(null)
  const pointer = useRef<Point>({ x: 0, y: 0 })
  // Ends the press or drag in progress; there is never more than one.
  const end = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => end.current?.(), [])

  const placeGhost = useCallback(
    () => placeCard(ghost.current, pointer.current),
    [],
  )

  const press = useCallback(
    (event: ReactPointerEvent<HTMLElement>, tabId: string) => {
      // A second finger or button never joins, or replaces, a drag.
      if (end.current || !event.isPrimary || event.button !== 0) return
      const source = event.currentTarget
      const id = event.pointerId
      const start = { x: event.clientX, y: event.clientY }
      const finger = /touch|pen/.test(event.pointerType)
      const listeners = new AbortController()
      let dragging = false
      let slipped = false
      let result: DropResult = {}
      let resolvedFor: LayoutState | undefined
      let frame = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      pointer.current = start

      const finish = () => {
        listeners.abort()
        clearTimeout(timer)
        cancelAnimationFrame(frame)
        end.current = undefined
        if (!dragging) return
        dragging = false
        delete document.documentElement.dataset.tabDrag
        if (source.hasPointerCapture?.(id)) source.releasePointerCapture(id)
        setDrag(undefined)
      }

      /** Finds the target under the pointer; false when the tab is gone. */
      const resolve = (): Tab | undefined => {
        const { state, tools, measure } = latest.current
        const tab = layoutPanels(state)
          .flatMap((panel) => panel.tabs)
          .find((candidate) => candidate.id === tabId)
        const geometry = measure()
        if (!tab || !geometry) return undefined
        const next = resolveDrop({
          point: pointer.current,
          geometry,
          state,
          tabId,
          tools,
          previous: result.region,
        })
        if (!resolvedFor || !sameDrop(result, next))
          setDrag({ tab, result: next })
        result = next
        resolvedFor = state
        document.documentElement.dataset.tabDrag = next.refused
          ? "refused"
          : "active"
        placeGhost()
        return tab
      }

      // Strips scroll while the pointer rests near their ends, and the
      // layout can change under a drag: both move what is under the pointer.
      const tick = () => {
        const moved = scrollStrip(pointer.current)
        if ((moved || resolvedFor !== latest.current.state) && !resolve()) {
          finish()
          return
        }
        frame = requestAnimationFrame(tick)
      }

      const begin = () => {
        dragging = true
        source.setPointerCapture?.(id)
        swallowNextClick()
        if (resolve()) frame = requestAnimationFrame(tick)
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
            pointer.current = point
            if (!resolve()) finish()
          } else if (finger) {
            // A finger that moves first is scrolling the strip.
            if (far > SLIP) finish()
          } else if (far >= THRESHOLD) {
            pointer.current = point
            begin()
          }
        },
        listen,
      )
      window.addEventListener(
        "pointerup",
        (up) => {
          if (up.pointerId !== id) return
          let tab: Tab | undefined
          if (dragging) {
            pointer.current = { x: up.clientX, y: up.clientY }
            tab = resolve()
          }
          const { target } = result
          finish()
          // A finger that held the tab and went nowhere asks for its menu, which
          // the browser would have shown.
          if (tab && finger && !slipped)
            source.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: up.clientX,
                clientY: up.clientY,
              }),
            )
          else if (tab && target) latest.current.onDrop(target, tab)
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
      window.addEventListener("blur", finish, { signal: listeners.signal })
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
        timer = setTimeout(begin, LONG_PRESS)
        // Once it drags, the finger must not also scroll the page or open
        // the menu a long press gives.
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
      end.current = finish
    },
    [placeGhost],
  )

  return { drag, press, ghost, placeGhost }
}
