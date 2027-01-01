import { cn } from "@rocky/ui/lib/utils"
import {
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useState,
} from "react"

import type { IconChoice } from "./lucide-icons.ts"

/** The height of a row, and the least width of an icon with its name. */
const ROW_REM = 5
const CELL_REM = 6
/** Rows drawn above and below those that can be seen. */
const MARGIN = 3

type View = { columns: number; from: number; to: number }

function remOf(element: Element): number {
  const root = getComputedStyle(element.ownerDocument.documentElement)
  return Number.parseFloat(root.fontSize) || 16
}

/**
 * A grid of icons with their names, of which one can be selected. There are
 * thousands, so only the rows in view are drawn. The grid has the focus, not
 * its icons, which come and go as it scrolls.
 */
export function IconGrid({
  ref,
  id,
  icons,
  active,
  selected,
  onMove,
  onLeave,
  onSelect,
  onConfirm,
}: {
  ref: RefObject<HTMLDivElement | null>
  id: string
  icons: readonly IconChoice[]
  /** The icon the keyboard is on; the first when it is not in `icons`. */
  active: string | undefined
  selected: string | undefined
  onMove: (name: string) => void
  /** Going up from the first row. */
  onLeave: () => void
  onSelect: (name: string) => void
  /** Enter, on the icon that is selected already. */
  onConfirm: () => void
}) {
  const [{ columns, from, to }, setView] = useState<View>({
    columns: 5,
    from: 0,
    to: 3 * MARGIN,
  })
  const rows = Math.ceil(icons.length / columns)
  const at = Math.max(
    icons.findIndex(({ name }) => name === active),
    0,
  )
  const row = Math.floor(at / columns)

  const measure = useCallback(() => {
    const list = ref.current
    if (!list) return
    const rem = remOf(list)
    const height = rem * ROW_REM
    const next: View = {
      columns: Math.max(Math.floor(list.clientWidth / (rem * CELL_REM)), 2),
      from: Math.max(Math.floor(list.scrollTop / height) - MARGIN, 0),
      to: Math.ceil((list.scrollTop + list.clientHeight) / height) + MARGIN,
    }
    setView((view) =>
      view.columns === next.columns &&
      view.from === next.from &&
      view.to === next.to
        ? view
        : next,
    )
  }, [ref])

  useLayoutEffect(() => {
    const list = ref.current
    if (!list) return
    measure()
    // jsdom has none.
    if (typeof ResizeObserver === "undefined") return
    const sizes = new ResizeObserver(measure)
    sizes.observe(list)
    return () => sizes.disconnect()
  }, [ref, measure])

  const reveal = useCallback(() => {
    const list = ref.current
    if (!list) return
    const height = remOf(list) * ROW_REM
    const top = row * height
    if (top < list.scrollTop) list.scrollTop = top
    else if (top + height > list.scrollTop + list.clientHeight)
      list.scrollTop = top + height - list.clientHeight
    measure()
  }, [ref, row, measure])
  // Other icons may leave the grid scrolled past them all.
  // oxlint-disable-next-line react/exhaustive-effect-dependencies
  useLayoutEffect(reveal, [reveal, icons])

  function onKeyDown(event: KeyboardEvent) {
    const last = icons.length - 1
    const page = Math.max(to - from - 2 * MARGIN - 1, 1) * columns
    const moves: Record<string, number> = {
      ArrowLeft: at - 1,
      ArrowRight: at + 1,
      ArrowUp: row === 0 ? at : at - columns,
      ArrowDown: row === rows - 1 ? at : at + columns,
      PageUp: at - page,
      PageDown: at + page,
      Home: 0,
      End: last,
    }
    if (event.key === "ArrowUp" && row === 0) onLeave()
    else if (event.key === "Enter" || event.key === " ") {
      const { name } = icons[at]
      if (name !== selected) onSelect(name)
      // Not the Enter that selected it, still held down.
      else if (event.key === "Enter" && !event.repeat) onConfirm()
    } else if (Object.hasOwn(moves, event.key))
      onMove(icons[Math.min(Math.max(moves[event.key], 0), last)].name)
    else return
    event.preventDefault()
  }

  const first = Math.min(from, rows) * columns
  const drawn = icons.slice(first, to * columns)
  const optionId = (index: number) => `${id}-${index}`
  return (
    <div
      ref={ref}
      id={id}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a select shows no grid of pictures
      role="listbox"
      aria-label="Icons"
      aria-activedescendant={
        at >= first && at < first + drawn.length ? optionId(at) : undefined
      }
      tabIndex={0}
      onScroll={measure}
      onFocus={(event) => {
        // The pointer is on an icon that is in view.
        if (event.currentTarget.matches(":focus-visible")) reveal()
      }}
      onKeyDown={onKeyDown}
      className="group/icons focus-visible:border-ring min-h-0 flex-1 overflow-y-auto rounded-md border outline-none"
    >
      <div
        role="presentation"
        style={{ "--height": `${rows * ROW_REM}rem` } as CSSProperties}
        className="relative h-(--height)"
      >
        <div
          role="presentation"
          style={
            {
              "--top": `${(first / columns) * ROW_REM}rem`,
              "--grid": `repeat(${columns}, minmax(0, 1fr))`,
              "--row": `${ROW_REM}rem`,
            } as CSSProperties
          }
          className="absolute inset-x-0 top-(--top) grid auto-rows-(--row) grid-cols-(--grid)"
        >
          {drawn.map(({ name, Icon }, index) => (
            // The grid takes the keys, for all of its icons.
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus
            <div
              key={name}
              id={optionId(first + index)}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- as above
              role="option"
              aria-label={name}
              aria-selected={name === selected}
              aria-setsize={icons.length}
              aria-posinset={first + index + 1}
              title={name}
              onClick={() => onSelect(name)}
              className={cn(
                "flex cursor-pointer flex-col items-center gap-1.5 rounded-md p-2 select-none",
                name === selected
                  ? "bg-accent text-accent-foreground ring-primary ring-1 ring-inset"
                  : "hover:bg-muted",
                first + index === at &&
                  "group-focus-visible/icons:ring-ring group-focus-visible/icons:ring-2 group-focus-visible/icons:ring-inset",
              )}
            >
              <Icon aria-hidden className="size-6 shrink-0" />
              <span className="line-clamp-2 max-w-full text-center text-xs wrap-anywhere">
                {name}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
