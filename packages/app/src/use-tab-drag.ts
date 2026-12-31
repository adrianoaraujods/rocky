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
import { watchPress } from "./pointer-drag.ts"
import {
  type DropGeometry,
  type DropResult,
  type DropTarget,
  type Point,
  resolveDrop,
  sameDrop,
} from "./tab-drop.ts"

// Rocky: the gesture that drags a tab (issue #83, ADR-0028).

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

/** What has a tab that is dragged out of the window. */
export interface TabDragAcross {
  /** Whether `tab` can go to another window. */
  takes: (tab: Tab) => boolean
  /** `tab` is at `point`, outside. False when the page has the drag no more. */
  over: (tab: Tab, point: Point) => boolean
  /** It came back, or the drag is over: a `drop` may follow. */
  out: () => void
  drop: (tab: Tab, point: Point) => void
}

export interface TabDragOptions {
  state: LayoutState
  tools: readonly ToolDefault[]
  /** Measures the window as it is now; undefined when there is none. */
  measure: () => DropGeometry | undefined
  /** The tab was let go over a target. */
  onDrop: (target: DropTarget, tab: Tab) => void
  /** Without it, a tab stays in the window. */
  across?: TabDragAcross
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

const isOutside = ({ x, y }: Point) =>
  x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight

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
      if (end.current) return
      const source = event.currentTarget
      let result: DropResult = {}
      let resolvedFor: LayoutState | undefined
      let dragged: Tab | undefined
      let outside = false
      pointer.current = { x: event.clientX, y: event.clientY }

      /** Finds the target under the pointer; false when the tab is gone. */
      const resolve = (): boolean => {
        const { state, tools, measure, across } = latest.current
        const tab = layoutPanels(state)
          .flatMap((panel) => panel.tabs)
          .find((candidate) => candidate.id === tabId)
        const geometry = measure()
        if (!tab || !geometry) return false
        const wasOutside = outside
        outside =
          across !== undefined &&
          across.takes(tab) &&
          isOutside(pointer.current)
        if (wasOutside && !outside) across?.out()
        const next = outside
          ? {}
          : resolveDrop({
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
        dragged = tab
        document.documentElement.dataset.tabDrag = next.refused
          ? "refused"
          : "active"
        placeGhost()
        return true
      }
      const moveOut = () =>
        !outside ||
        !dragged ||
        (latest.current.across?.over(dragged, pointer.current) ?? true)
      const moveTo = (point: Point) => {
        pointer.current = point
        return resolve() && moveOut()
      }

      end.current = watchPress(
        event,
        {
          begin: moveTo,
          move: moveTo,
          // Strips scroll while the pointer rests near their ends, and the
          // layout can change under a drag: both move what is under the
          // pointer.
          tick() {
            const moved = scrollStrip(pointer.current)
            return moved || resolvedFor !== latest.current.state
              ? resolve()
              : true
          },
          outlastsBlur: () =>
            dragged !== undefined &&
            (latest.current.across?.takes(dragged) ?? false),
          end() {
            if (outside) latest.current.across?.out()
            delete document.documentElement.dataset.tabDrag
            setDrag(undefined)
          },
          drop(held, at) {
            // A finger that held the tab and went nowhere asks for its menu,
            // which the browser would have shown.
            if (held)
              source.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  clientX: at.x,
                  clientY: at.y,
                }),
              )
            else if (dragged && outside)
              latest.current.across?.drop(dragged, at)
            else if (dragged && result.target)
              latest.current.onDrop(result.target, dragged)
          },
        },
        () => {
          end.current = undefined
        },
      )
    },
    [placeGhost],
  )

  return { drag, press, ghost, placeGhost }
}
