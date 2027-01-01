// The parts the sidebar tools share (search, backlinks, outline, bookmarks),
// so they read as one family and fit any panel: header, rows and messages.

import "./tool-panel.css"
import { cn } from "@rocky/ui/lib/utils"
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react"

import { NoteIcon } from "./note-icons.tsx"
import { noteNameOf } from "./paths.ts"

const ROW = "[data-tool-row]"
const STOP = `[data-tool-input], ${ROW}`

/**
 * Moves focus with the arrow keys, Home and End between a tool's rows, and
 * its input above them when it has one.
 */
export function moveRowFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const panel = event.currentTarget.closest("[data-tool-panel]")
  if (!panel) return
  const stops = [...panel.querySelectorAll<HTMLElement>(STOP)]
  const rows = stops.filter((stop) => stop.matches(ROW))
  const at = stops.indexOf(event.currentTarget)
  let next: HTMLElement | undefined
  if (event.key === "ArrowDown") next = stops[at + 1]
  else if (event.key === "ArrowUp") next = stops[at - 1]
  else if (event.key === "Home") next = rows[0]
  else if (event.key === "End") next = rows.at(-1)
  else return
  event.preventDefault()
  next?.focus()
}

/**
 * One tool's frame: what stays put, and a list that scrolls under it. The
 * tool's own name is not repeated here: its tab or its panel shows it.
 */
export function ToolPanel({
  label,
  header,
  subject,
  detail,
  busy,
  children,
}: {
  label: string
  /** The tool's controls. */
  header?: ReactNode
  /** The note the tool is about. */
  subject?: string
  /** How much of it there is, beside `subject`. */
  detail?: string
  /** Whether what is shown is about to be replaced. */
  busy?: boolean
  children: ReactNode
}) {
  const panel = useRef<HTMLElement>(null)

  // The rows are one stop for Tab: the row last focused, else the current
  // one, else the first. The arrow keys reach the others.
  useLayoutEffect(() => {
    const rows = [...(panel.current?.querySelectorAll<HTMLElement>(ROW) ?? [])]
    const stop =
      rows.find((row) => row === document.activeElement) ??
      rows.find((row) => row.hasAttribute("aria-current")) ??
      rows.find((row) => row.tabIndex === 0) ??
      rows[0]
    for (const row of rows) row.tabIndex = row === stop ? 0 : -1
  })

  return (
    <section
      ref={panel}
      aria-label={label}
      aria-busy={busy || undefined}
      data-tool-panel=""
      className="flex size-full min-w-0 flex-col overflow-hidden text-sm"
    >
      {header && (
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5">
          {header}
        </div>
      )}
      {subject && (
        <p className="text-muted-foreground flex shrink-0 gap-3 px-3 pt-2 text-xs">
          <span className="min-w-0 flex-1 truncate" title={subject}>
            {subject}
          </span>
          {detail && <span className="shrink-0 tabular-nums">{detail}</span>}
        </p>
      )}
      <div
        data-tool-scroll=""
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
      >
        {children}
      </div>
    </section>
  )
}

/** One thing a tool lists: a button that opens it. */
export function ToolRow({
  className,
  onKeyDown,
  onFocus,
  ...props
}: Omit<ComponentProps<"button">, "type" | "tabIndex">) {
  return (
    <button
      type="button"
      data-tool-row=""
      className={cn(
        "hover:bg-foreground/5 active:bg-foreground/8 aria-current:bg-foreground/8 focus-visible:ring-ring relative block min-h-7 w-full rounded-md px-2 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
        "aria-current:before:bg-primary before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full",
        className,
      )}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (!event.defaultPrevented) moveRowFocus(event)
      }}
      onFocus={(event) => {
        onFocus?.(event)
        const row = event.currentTarget
        for (const other of row
          .closest("[data-tool-panel]")
          ?.querySelectorAll<HTMLElement>(ROW) ?? [])
          other.tabIndex = other === row ? 0 : -1
      }}
      {...props}
    />
  )
}

/**
 * The name of the file at `path` with its icon before it and its folder, or
 * another `detail`, beside it, which gives way first.
 */
export function FileLabel({
  path,
  file,
  name,
  detail = folderOf(path),
}: {
  path: string
  /** Whether it is no note. */
  file?: boolean
  name: string
  detail?: string
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <NoteIcon
        path={path}
        file={file}
        className="text-muted-foreground size-4 shrink-0 self-center"
      />
      <span className="max-w-full min-w-0 shrink-0 truncate">{name}</span>{" "}
      {detail && (
        <span className="text-muted-foreground min-w-0 truncate text-xs">
          {detail}
        </span>
      )}
    </span>
  )
}

/** The folder of the file at `path`, "" at the vault root. */
export function folderOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("/"), 0))
}

/** A path's last part, extension included. */
export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

/** A note's path without its extension. */
const place = (path: string) => `${folderOf(path)}/${noteNameOf(path)}`

/**
 * The names to list the notes at `paths` by. A note keeps its extension when
 * another would otherwise read the same (`Ideas.typ` and `Ideas.md`).
 */
export function noteLabels(paths: readonly string[]): (path: string) => string {
  const places = new Map<string, number>()
  for (const path of new Set(paths))
    places.set(place(path), (places.get(place(path)) ?? 0) + 1)
  return (path) =>
    (places.get(place(path)) ?? 0) > 1 ? fileNameOf(path) : noteNameOf(path)
}

/** `1 note`, `2 notes`. */
export function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`
}

/** Why a tool lists nothing, with a hint at what would change that. */
export function ToolMessage({
  children,
  hint,
}: {
  children: ReactNode
  hint?: ReactNode
}) {
  return (
    <div className="text-muted-foreground px-2 py-1.5 text-pretty">
      <p>{children}</p>
      {hint && <p className="mt-1 text-xs">{hint}</p>}
    </div>
  )
}

/** Something went wrong. */
export function ToolError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-destructive px-2 py-1.5 break-words">
      {children}
    </p>
  )
}

/** A wait, said only once it is long enough to notice, so nothing flashes. */
export function ToolWaiting({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground px-2 py-1.5 transition-opacity delay-200 duration-150 starting:opacity-0">
      {children}
    </p>
  )
}
