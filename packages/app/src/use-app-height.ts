import { useEffect } from "react"

/** What keeps the caret from touching the edge of what is visible. */
const MARGIN = 24

/** How far to scroll so that `caret` is inside `view`; 0 when it is. */
export function scrollToShow(
  caret: { top: number; bottom: number },
  view: { top: number; bottom: number },
): number {
  if (caret.bottom + MARGIN > view.bottom) {
    // Never so far that a tall caret box loses its top.
    return Math.max(
      0,
      Math.min(caret.bottom + MARGIN - view.bottom, caret.top - view.top),
    )
  }
  return caret.top < view.top ? caret.top - view.top - MARGIN : 0
}

/** Where typing goes, in window pixels. */
function caretBox(active: HTMLElement): DOMRect {
  if (active.isContentEditable) {
    const selection = window.getSelection()
    if (selection?.rangeCount) {
      const range = selection.getRangeAt(0)
      const box = range.getClientRects?.()[0]
      if (box) return box
      const { startContainer: at } = range
      const element = at instanceof Element ? at : at.parentElement
      // An empty line has no text to measure.
      if (element && element !== active) return element.getBoundingClientRect()
    }
  }
  return active.getBoundingClientRect()
}

function revealCaret() {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return
  if (!active.isContentEditable && !active.matches("input, textarea")) return
  let scroller = active.parentElement
  while (scroller) {
    const { overflowY } = getComputedStyle(scroller)
    if (
      /auto|scroll/.test(overflowY) &&
      scroller.scrollHeight > scroller.clientHeight + 1
    ) {
      break
    }
    scroller = scroller.parentElement
  }
  scroller?.scrollBy({
    top: scrollToShow(caretBox(active), scroller.getBoundingClientRect()),
    behavior: "instant",
  })
}

/**
 * Keeps the app as tall as what the on-screen keyboard leaves visible, with
 * the caret in view. Android and Firefox make the page shorter themselves
 * (`interactive-widget` in index.html); iOS only shrinks the visual viewport,
 * so there `--app-height` follows it. Pinch zoom shrinks it too, and is left
 * alone.
 */
export function useAppHeight(): void {
  useEffect(() => {
    const view = window.visualViewport
    const page = document.documentElement
    let frame = 0
    let last = view?.height ?? window.innerHeight
    const update = () => {
      const height = view ? view.height : window.innerHeight
      if (view && view.scale > 1.01) return
      if (window.innerHeight - height > 1) {
        page.style.setProperty("--app-height", `${Math.round(height)}px`)
        // iOS also pushes the page up to show the field; it fits now.
        if (view && view.offsetTop > 0) window.scrollTo(0, 0)
      } else page.style.removeProperty("--app-height")
      if (height < last - 1) {
        // The panels take their new sizes at the end of the next frame.
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(revealCaret)
        })
      }
      last = height
    }
    const listeners = new AbortController()
    const { signal } = listeners
    view?.addEventListener("resize", update, { signal })
    window.addEventListener("resize", update, { signal })
    return () => {
      listeners.abort()
      cancelAnimationFrame(frame)
      page.style.removeProperty("--app-height")
    }
  }, [])
}
