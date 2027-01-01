import { cn } from "@rocky/ui/lib/utils"
import { BanIcon } from "lucide-react"
import {
  type ComponentProps,
  type CSSProperties,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react"

import { type Tab, tabTitle } from "./layout.ts"
import { TabIcon } from "./tab-icon.tsx"
import type { Rect } from "./tiling.ts"
import type { DropResult } from "./tab-drop.ts"
import type { TabDragHandle } from "./use-tab-drag.ts"

/** How long the preview takes to reach a new target. */
const GLIDE = "transform 140ms cubic-bezier(0.23, 1, 0.32, 1)"
const FADE = "opacity 100ms cubic-bezier(0.23, 1, 0.32, 1)"

const PLACED = "absolute top-(--y) left-(--x) h-(--h) w-(--w)"

/** An element over `rect`, in window pixels. */
function Placed({
  rect,
  className,
  ...rest
}: { rect: Rect } & ComponentProps<"div">) {
  return (
    <div
      {...rest}
      className={cn(PLACED, className)}
      style={
        {
          "--x": `${rect.x}px`,
          "--y": `${rect.y}px`,
          "--w": `${rect.width}px`,
          "--h": `${rect.height}px`,
        } as CSSProperties
      }
    />
  )
}

/**
 * The one rectangle that shows where the tab lands. It is laid out at its
 * true place at once and glides there from wherever it was drawn, so a new
 * target can take it over half way.
 */
function Preview({
  rect: given,
  inStrip,
}: {
  rect: Rect | undefined
  /** In a strip the insertion line is what counts, so the strip only tints. */
  inStrip: boolean
}) {
  // Every pointer move measures a new object; only a new place glides.
  const { x, y, width, height } = given ?? {}
  const rect = useMemo(
    () =>
      x === undefined ||
      y === undefined ||
      width === undefined ||
      height === undefined
        ? undefined
        : { x, y, width, height },
    [x, y, width, height],
  )
  const element = useRef<HTMLDivElement>(null)
  const shown = useRef(false)
  useLayoutEffect(() => {
    const preview = element.current
    if (!preview) return
    if (!rect) {
      shown.current = false
      preview.style.transition = FADE
      preview.style.opacity = "0"
      return
    }
    const from = preview.getBoundingClientRect()
    preview.style.transition = "none"
    preview.style.transform = "none"
    preview.style.setProperty("--x", `${rect.x}px`)
    preview.style.setProperty("--y", `${rect.y}px`)
    preview.style.setProperty("--w", `${rect.width}px`)
    preview.style.setProperty("--h", `${rect.height}px`)
    const still =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
    const glides = shown.current && !still && from.width > 0 && from.height > 0
    if (glides) {
      preview.style.transform = `translate(${from.x - rect.x}px, ${from.y - rect.y}px) scale(${from.width / rect.width}, ${from.height / rect.height})`
    }
    // Commits the start of the glide before the transition is turned on.
    preview.getBoundingClientRect()
    preview.style.transition = `${GLIDE}, ${FADE}`
    preview.style.transform = "none"
    preview.style.opacity = "1"
    shown.current = true
  }, [rect])
  return (
    <div
      ref={element}
      data-tab-drop-preview={rect ? "" : undefined}
      className={cn(
        PLACED,
        "bg-info/20 origin-top-left rounded-sm border-2 opacity-0",
        inStrip ? "border-transparent" : "border-info",
      )}
    />
  )
}

/**
 * What a drag draws over the app: where the tab lands, and the tab itself. A
 * drag from the file tree has no `tab`: the browser draws what is dragged, and
 * needs the pointer's events to reach what is below.
 */
export function TabDragOverlay({
  drag: { tab, result },
  handle: { ghost, placeGhost },
  tools,
}: {
  drag: { tab?: Tab; result: DropResult }
  handle: Pick<TabDragHandle, "ghost" | "placeGhost">
  tools: readonly { id: string; name?: string }[]
}) {
  const { target, content, refused } = result
  const lands = target?.line ? undefined : (target ?? content)
  // In a strip the rectangle is too thin for a label, and a refusal has none:
  // the ghost then says it.
  const note = target ? target.line && target.label : refused
  // Its size changes with what it says, and with that where it fits.
  useLayoutEffect(placeGhost, [placeGhost, note])
  return (
    // Also the shield: while it is there, no frame, PDF or editor below gets
    // a pointer event, and native web pages, which draw above the page, step
    // aside as they do for a dialog or a divider's drag.
    <div
      aria-hidden
      data-tab-drag-overlay
      data-covers-web-pages
      className={cn(
        "fixed inset-0 z-50 overflow-hidden select-none",
        !tab && "pointer-events-none",
      )}
    >
      {target?.others.map((other, index) => (
        <Placed
          key={index}
          rect={other}
          data-tab-drop-other
          className="border-info/60 rounded-sm border border-dashed"
        />
      ))}
      <Preview
        rect={(target ?? content)?.preview}
        inStrip={target?.line !== undefined}
      />
      {lands && (
        <Placed rect={lands.preview} className="flex justify-center">
          <span
            data-tab-drop-label
            className="bg-info text-background mt-10 h-fit max-w-full truncate rounded-md px-2 py-1 text-sm font-medium shadow-md"
          >
            {lands.label}
          </span>
        </Placed>
      )}
      {target?.line && (
        <Placed
          rect={target.line}
          data-tab-drop-line
          className="bg-info rounded-full"
        />
      )}
      <div
        ref={ghost}
        data-tab-drag-ghost
        className="absolute top-0 left-0 will-change-transform"
      >
        <div
          className={cn(
            "bg-popover text-popover-foreground absolute flex w-max max-w-72 flex-col rounded-md border text-sm shadow-lg",
            !tab && !note && "hidden",
          )}
        >
          {tab && (
            <span className="flex items-center gap-2 px-2 py-1">
              <TabIcon tab={tab} className="size-4 shrink-0" />
              <span className="truncate">{tabTitle(tab, tools)}</span>
            </span>
          )}
          {note && (
            <span
              data-tab-drop-label
              className={cn(
                "flex items-center gap-2 px-2 py-1 font-medium",
                tab && "border-t",
                refused ? "text-destructive" : "text-info",
              )}
            >
              {refused && <BanIcon aria-hidden className="size-4 shrink-0" />}
              {note}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
