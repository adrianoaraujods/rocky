import { cn } from "@rocky/ui/lib/utils"
import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react"

import { type Axis, clampSpan, keySize, type Span } from "./layout-size.ts"

export type DividerProps = {
  /** What it resizes, such as "Resize left sidebar". */
  label: string
  /** The way it moves: `x` for a vertical line between side-by-side areas. */
  axis: Axis
  /** 1 when the sized area is left of or above the line, -1 when after it. */
  direction: 1 | -1
  /** An element whose size changes whenever the sized area's does. */
  watch: () => Element | null
  /** Reads the sized area's size and limits off the screen, in pixels. */
  measure: () => Span | undefined
  /**
   * Draws a size without keeping it; undefined draws the kept size again. A
   * drag goes through this, not React, so it costs one browser layout a move.
   */
  preview: (size: number | undefined) => void
  /** Keeps a size. */
  onResize: (size: number) => void
  /** Gives back the default size (a double click). */
  onReset: () => void
}

/** A drag in progress: where it was grabbed and what it has drawn. */
type Drag = {
  pointerId: number
  from: number
  span: Span
  size: number
}

const rounded = (span: Span): Span => ({
  size: Math.round(span.size),
  min: Math.round(span.min),
  max: Math.round(span.max),
})

/**
 * The line between two zones or panels (ADR-0028), dragged or moved with the
 * keyboard: an ARIA window splitter. The line is 1px and its hit area 9px. A
 * drag covers the window with a shield, so frames and editors under the
 * pointer never see it, the cursor stays, and native web pages, which draw
 * above the page, step aside as they do for a dialog.
 */
export function Divider({
  label,
  axis,
  direction,
  watch,
  measure,
  preview,
  onResize,
  onReset,
}: DividerProps) {
  const separator = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const [dragging, setDragging] = useState(false)
  const [span, setSpan] = useState<Span>({ size: 0, min: 0, max: 0 })
  // Read by effects and listeners that must not start over on every render.
  const latest = useRef({ watch, measure, preview, onResize })
  useEffect(() => {
    latest.current = { watch, measure, preview, onResize }
  })

  /** Reports the size as it is on screen to assistive technology. */
  const sync = useCallback(() => {
    const measured = latest.current.measure()
    if (!measured) return
    const next = rounded(measured)
    setSpan((shown) =>
      shown.size === next.size &&
      shown.min === next.min &&
      shown.max === next.max
        ? shown
        : next,
    )
  }, [])
  // The sizes follow the window and other dividers, not only this one.
  useEffect(() => {
    const watched = latest.current.watch()
    if (!watched || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      if (!drag.current) sync()
    })
    observer.observe(watched)
    return () => observer.disconnect()
  }, [sync])

  // Once a drag's size has been kept or given up, and at the start.
  useEffect(() => {
    if (!dragging) sync()
  }, [dragging, sync])

  const end = useCallback((keep: boolean) => {
    const ended = drag.current
    if (!ended) return
    drag.current = undefined
    setDragging(false)
    const target = separator.current
    if (target?.hasPointerCapture?.(ended.pointerId)) {
      target.releasePointerCapture(ended.pointerId)
    }
    // Back to what React drew, so that its next drawing starts from there.
    latest.current.preview(undefined)
    if (keep && ended.size !== ended.span.size) {
      latest.current.onResize(ended.size)
    }
  }, [])

  // A sidebar collapsed by its keybind takes its divider away mid-drag.
  useEffect(() => () => end(false), [end])

  // Escape gives up a drag, before anything else hears it.
  useEffect(() => {
    if (!dragging) return
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      end(false)
    }
    window.addEventListener("keydown", onEscape, true)
    return () => window.removeEventListener("keydown", onEscape, true)
  }, [dragging, end])

  const position = (event: PointerEvent) =>
    axis === "x" ? event.clientX : event.clientY

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || drag.current) return
    const measured = measure()
    if (!measured) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = {
      pointerId: event.pointerId,
      from: position(event),
      span: measured,
      size: measured.size,
    }
    setDragging(true)
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    // The button went up where the window could not see it.
    if (event.buttons === 0) {
      end(true)
      return
    }
    const size = clampSpan(
      current.span.size + (position(event) - current.from) * direction,
      current.span,
    )
    if (size === current.size) return
    current.size = size
    preview(size)
    setSpan(rounded({ ...current.span, size }))
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || drag.current) return
    const measured = measure()
    if (!measured) return
    const size = keySize(event.key, event.shiftKey, axis, direction, measured)
    if (size === undefined) return
    event.preventDefault()
    if (size !== measured.size) onResize(size)
  }

  const horizontal = axis === "x"
  return (
    <div
      className={cn(
        "bg-border relative z-20 shrink-0",
        horizontal ? "w-px" : "h-px",
      )}
    >
      {/* A splitter that can be moved is a widget, which the rule below does
          not know: https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/ */}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={separator}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an hr takes no children and is no widget
        role="separator"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        aria-label={label}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuenow={span.size}
        aria-valuemin={span.min}
        aria-valuemax={span.max}
        aria-valuetext={`${span.size} pixels`}
        data-dragging={dragging || undefined}
        onFocus={sync}
        onKeyDown={onKeyDown}
        // Keeps the focus where it is, and starts no text selection.
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => {
          if (event.pointerId === drag.current?.pointerId) end(true)
        }}
        onPointerCancel={() => end(false)}
        onLostPointerCapture={() => end(false)}
        onDoubleClick={onReset}
        className={cn(
          "group/divider absolute touch-none outline-none select-none",
          horizontal
            ? "-inset-x-1 inset-y-0 cursor-col-resize"
            : "inset-x-0 -inset-y-1 cursor-row-resize",
        )}
      >
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute opacity-0 transition-opacity duration-100",
            horizontal ? "inset-x-0.75 inset-y-0" : "inset-x-0 inset-y-0.75",
            // The wait keeps a pointer that only passes by from flashing it.
            "group-hover/divider:bg-ring group-hover/divider:opacity-100 group-hover/divider:delay-100",
            "group-focus-visible/divider:bg-ring group-focus-visible/divider:opacity-100 group-focus-visible/divider:transition-none",
            "group-data-dragging/divider:bg-primary group-data-dragging/divider:opacity-100 group-data-dragging/divider:transition-none",
          )}
        />
        {dragging && (
          <div
            data-covers-web-pages
            className={cn(
              "fixed inset-0 z-50",
              horizontal ? "cursor-col-resize" : "cursor-row-resize",
            )}
          />
        )}
      </div>
    </div>
  )
}
