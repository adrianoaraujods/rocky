import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"

import { watchPress } from "./pointer-drag.ts"
import type { Point } from "./tab-drop.ts"

/** How near the edge of what scrolls the pointer scrolls it, and how fast. */
const SCROLL_ZONE = 32
const SCROLL_SPEED = 10

/** A property being dragged, and where it would land. */
export type PropertyDrag = {
  key: string
  /**
   * The property it would go before, or null to go last. Undefined where it
   * would stay in its place.
   */
  before: string | null | undefined
}

/** What scrolls around `element`, if anything does. */
function scrollerOf(element: HTMLElement): HTMLElement | undefined {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (
      at.scrollHeight > at.clientHeight &&
      /auto|scroll/.test(getComputedStyle(at).overflowY)
    )
      return at
  return undefined
}

function scrollNear(scroller: HTMLElement | undefined, y: number) {
  if (!scroller) return
  const { top, bottom } = scroller.getBoundingClientRect()
  const [above, below] = [y - top, bottom - y]
  // Past the edge counts as at it.
  const near = Math.max(0, Math.min(above, below))
  if (near >= SCROLL_ZONE) return
  scroller.scrollTop +=
    Math.ceil((1 - near / SCROLL_ZONE) * SCROLL_SPEED) *
    (above < below ? -1 : 1)
}

/** Drags the rows of `list` that show, each with its key in `data-property`. */
export function usePropertyDrag(
  list: RefObject<HTMLElement | null>,
  /** False while nothing can be moved; that ends a drag too. */
  enabled: boolean,
  /** The property was let go before another, or last. */
  onMove: (key: string, before: string | undefined) => void,
): {
  drag: PropertyDrag | undefined
  /** Starts watching a press on the property `key`. */
  press: (event: ReactPointerEvent<HTMLElement>, key: string) => void
} {
  const [drag, setDrag] = useState<PropertyDrag>()
  const latest = useRef(onMove)
  useEffect(() => {
    latest.current = onMove
  })
  // Ends the press or drag in progress; there is never more than one.
  const end = useRef<() => void>(undefined)
  useEffect(() => {
    if (!enabled) end.current?.()
  }, [enabled])
  useEffect(() => () => end.current?.(), [])

  const press = useCallback(
    (event: ReactPointerEvent<HTMLElement>, key: string) => {
      if (end.current || !list.current) return
      const scroller = scrollerOf(list.current)
      let pointer: Point = { x: event.clientX, y: event.clientY }
      let before: string | null | undefined

      /** Finds the place under the pointer; false when the row is gone. */
      const resolve = () => {
        const rows = [
          ...(list.current?.querySelectorAll<HTMLElement>(
            "[data-property]:not([hidden])",
          ) ?? []),
        ]
        const from = rows.findIndex((row) => row.dataset.property === key)
        if (from < 0) return false
        const under = rows.findIndex((row) => {
          const { top, height } = row.getBoundingClientRect()
          return pointer.y < top + height / 2
        })
        const to = under < 0 ? rows.length : under
        before =
          to === from || to === from + 1
            ? undefined
            : (rows[to]?.dataset.property ?? null)
        const next = before
        setDrag((shown) =>
          shown?.key === key && shown.before === next
            ? shown
            : { key, before: next },
        )
        return true
      }
      const moveTo = (point: Point) => {
        pointer = point
        return resolve()
      }

      end.current = watchPress(
        event,
        {
          begin(point) {
            document.documentElement.dataset.propertyDrag = ""
            return moveTo(point)
          },
          move: moveTo,
          tick() {
            scrollNear(scroller, pointer.y)
            return resolve()
          },
          end() {
            delete document.documentElement.dataset.propertyDrag
            setDrag(undefined)
          },
          drop() {
            if (before !== undefined) latest.current(key, before ?? undefined)
          },
        },
        () => {
          end.current = undefined
        },
      )
    },
    [list],
  )

  return { drag, press }
}
