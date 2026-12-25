import { Button } from "@rocky/ui/components/button"
import { cn } from "@rocky/ui/lib/utils"
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  type LucideIcon,
} from "lucide-react"
import { type RefObject, useCallback, useEffect, useRef } from "react"

/** How much of the tabs in view a click scrolls past; the rest stays in sight. */
const PAGE = 0.8
/** How long a press lasts before it keeps scrolling. */
const HOLD_MS = 400
/** A click this soon after another adds to its scroll, still under way. */
const GLIDE_MS = 500
/** How fast a held arrow scrolls, in pixels a second. */
const HOLD_SPEED = 900

type ArrowEnd = "before" | "after"

const ARROWS: Record<
  "row" | "column",
  Record<ArrowEnd, { label: string; icon: LucideIcon }>
> = {
  row: {
    before: { label: "Scroll tabs left", icon: ChevronLeftIcon },
    after: { label: "Scroll tabs right", icon: ChevronRightIcon },
  },
  column: {
    before: { label: "Scroll tabs up", icon: ChevronUpIcon },
    after: { label: "Scroll tabs down", icon: ChevronDownIcon },
  },
}

/**
 * The button at one end of a crowded tab strip, which scrolls its tabs: a
 * click by most of what is in view, a held press for as long as it lasts. It
 * moves the view and not the tabs.
 */
export function StripArrow({
  list,
  end,
  vertical,
  disabled,
}: {
  /** The tab list to scroll. */
  list: RefObject<HTMLElement | null>
  end: ArrowEnd
  vertical: boolean
  /** Nothing is left to show at this end. */
  disabled: boolean
}) {
  const { label, icon: Icon } = ARROWS[vertical ? "column" : "row"][end]
  const direction = end === "before" ? -1 : 1
  const press = useRef<AbortController>(undefined)
  // Whether the last press scrolled by being held: its click does nothing.
  const held = useRef(false)
  // Where the last click scrolls to, and when it was.
  const goal = useRef({ at: 0, time: -Infinity })

  const release = useCallback(() => press.current?.abort(), [])
  useEffect(() => release, [release])
  // At the end there is nothing to hold for, and a disabled button may not
  // hear of the release.
  useEffect(() => {
    if (disabled) release()
  }, [disabled, release])

  function hold() {
    release()
    held.current = false
    const pressed = new AbortController()
    press.current = pressed
    const { signal } = pressed
    let frame = 0
    let last: number | undefined
    const scroll = (now: number) => {
      const view = list.current
      if (view && last !== undefined) {
        const by = (direction * HOLD_SPEED * (now - last)) / 1000
        view.scrollBy({ [vertical ? "top" : "left"]: by, behavior: "instant" })
      }
      last = now
      frame = requestAnimationFrame(scroll)
    }
    const timer = setTimeout(() => {
      held.current = true
      frame = requestAnimationFrame(scroll)
    }, HOLD_MS)
    signal.addEventListener("abort", () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
    })
    for (const type of ["pointerup", "pointercancel", "blur"]) {
      window.addEventListener(type, release, { signal })
    }
  }

  return (
    <Button
      variant="ghost"
      size="icon-xs"
      // Out of the tab order: the arrow keys reach every tab, and scroll.
      tabIndex={-1}
      aria-label={label}
      title={label}
      disabled={disabled}
      // The focus stays where the user is working.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.isPrimary && event.button === 0) hold()
      }}
      // What a finger that holds would open.
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        const view = list.current
        // A click with no pointer, from assistive technology, was never held.
        if (!view || (held.current && event.detail > 0)) return
        const still = window.matchMedia?.(
          "(prefers-reduced-motion: reduce)",
        ).matches
        const [now, shown, length] = vertical
          ? [view.scrollTop, view.clientHeight, view.scrollHeight]
          : [view.scrollLeft, view.clientWidth, view.scrollWidth]
        const time = performance.now()
        const from = time - goal.current.time < GLIDE_MS ? goal.current.at : now
        const at = Math.max(
          0,
          Math.min(from + direction * shown * PAGE, length - shown),
        )
        goal.current = { at, time }
        view.scrollTo({
          [vertical ? "top" : "left"]: at,
          behavior: still ? "instant" : "smooth",
        })
      }}
      className={cn(
        // A disabled one still takes the pointer: behind it, a press would
        // move the window, and a double click maximise it.
        "text-muted-foreground rounded-none disabled:pointer-events-auto disabled:opacity-30 disabled:hover:bg-transparent",
        vertical ? "w-full" : "h-full",
      )}
    >
      <Icon aria-hidden />
    </Button>
  )
}
