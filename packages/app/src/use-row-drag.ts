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

/** A row being dragged, and where it would land. */
export type RowDrag = {
  key: string
  /**
   * The row it would go before, or null to go last. Undefined where it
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

/** Drags the rows of `list` that show, each with its key in the data attribute
 * that `rows` names. */
export function useRowDrag(
  list: RefObject<HTMLElement | null>,
  /** False while nothing can be moved; that ends a drag too. */
  enabled: boolean,
  /** The row was let go before another, or last. */
  onMove: (key: string, before: string | undefined) => void,
  rows: "property" | "item" = "property",
): {
  drag: RowDrag | undefined
  /** Starts watching a press on the row `key`. */
  press: (event: ReactPointerEvent<HTMLElement>, key: string) => void
} {
  const [drag, setDrag] = useState<RowDrag>()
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
        const shown = [
          ...(list.current?.querySelectorAll<HTMLElement>(
            `[data-${rows}]:not([hidden])`,
          ) ?? []),
        ]
        const from = shown.findIndex((row) => row.dataset[rows] === key)
        if (from < 0) return false
        const under = shown.findIndex((row) => {
          const { top, height } = row.getBoundingClientRect()
          return pointer.y < top + height / 2
        })
        const to = under < 0 ? shown.length : under
        before =
          to === from || to === from + 1
            ? undefined
            : (shown[to]?.dataset[rows] ?? null)
        const next = before
        setDrag((known) =>
          known?.key === key && known.before === next
            ? known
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
            document.documentElement.dataset.rowDrag = ""
            return moveTo(point)
          },
          move: moveTo,
          tick() {
            scrollNear(scroller, pointer.y)
            return resolve()
          },
          end() {
            delete document.documentElement.dataset.rowDrag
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
    [list, rows],
  )

  return { drag, press }
}
