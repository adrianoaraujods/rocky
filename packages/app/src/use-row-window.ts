import { type RefObject, useLayoutEffect, useState } from "react"

/** Shorter lists are drawn whole. */
const WHOLE = 300
/** Rows drawn beyond each edge of the window, and the step it moves in. */
const MARGIN = 20
/** The height of a row of the file tree, in rem (`h-7`). */
export const ROW_REM = 1.75

/**
 * Which rows of a long list to draw: those in the window and some around it,
 * from `from` up to `to`. `list` holds rows of one height, `rem`.
 */
export function useRowWindow(
  list: RefObject<HTMLElement | null>,
  count: number,
  rem = ROW_REM,
): { from: number; to: number } {
  const [range, setRange] = useState({ from: 0, to: 3 * MARGIN })
  const long = count > WHOLE

  useLayoutEffect(() => {
    const element = list.current
    if (!long || !element) return
    function measure() {
      if (!element) return
      const size = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      )
      const height = (size || 16) * rem
      // Whatever scrolls the list, the window bounds what can be seen of it.
      const above = Math.max(0, -element.getBoundingClientRect().top) / height
      const first = Math.floor(above / MARGIN) * MARGIN
      const from = Math.max(0, first - MARGIN)
      const to = first + Math.ceil(window.innerHeight / height) + 2 * MARGIN
      setRange((current) =>
        current.from === from && current.to === to ? current : { from, to },
      )
    }
    measure()
    // Scrolling does not bubble: any element around the list may do it.
    const scrolling = { capture: true, passive: true }
    document.addEventListener("scroll", measure, scrolling)
    window.addEventListener("resize", measure)
    const sizes =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure)
    sizes?.observe(element)
    return () => {
      document.removeEventListener("scroll", measure, scrolling)
      window.removeEventListener("resize", measure)
      sizes?.disconnect()
    }
  }, [list, long, rem])

  return long ? range : { from: 0, to: count }
}
