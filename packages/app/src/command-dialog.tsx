import { AppDialog, type AppDialogProps } from "@rocky/ui/components/dialog"
import { cn } from "@rocky/ui/lib/utils"
import { useEffect, useRef, useState } from "react"

/** One keyboard-reachable action or destination in a `CommandDialog`. */
export type CommandDialogEntry = {
  id: string
  label: string
  /** Extra text the filter matches, such as an alias or command category. */
  keywords?: string[]
  detail?: string
  shortcut?: string
  disabled?: boolean
}

export type CommandDialogProps = {
  open: boolean
  title: string
  inputLabel: string
  /** `undefined` while the entries are being loaded. */
  entries: CommandDialogEntry[] | undefined
  emptyMessage: string
  loadingMessage?: string
  /** Overrides where focus goes after a command closes the dialog. */
  finalFocus?: AppDialogProps["finalFocus"]
  onOpenChange: (open: boolean) => void
  onPick: (entry: CommandDialogEntry) => void
}

/**
 * A filtered, keyboard-first list in a modal dialog. The filter keeps focus:
 * arrows move through enabled entries and Enter picks the highlighted one.
 * Hosts mount it fresh for each opening, which resets the filter and highlight.
 */
export function CommandDialog({
  open,
  title,
  inputLabel,
  entries,
  emptyMessage,
  loadingMessage = "Loading…",
  finalFocus,
  onOpenChange,
  onPick,
}: CommandDialogProps) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
  }, [])

  const q = query.trim().toLowerCase()
  const matches = (entries ?? []).filter((entry) =>
    [entry.label, entry.detail, ...(entry.keywords ?? [])].some((text) =>
      text?.toLowerCase().includes(q),
    ),
  )
  const enabled = matches.filter((entry) => !entry.disabled)
  const current = Math.min(active, Math.max(enabled.length - 1, 0))
  const activeId = enabled[current]?.id

  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      finalFocus={finalFocus}
    >
      <input
        ref={input}
        type="text"
        aria-label={inputLabel}
        placeholder={`${inputLabel}…`}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault()
            setActive((was) =>
              Math.min(was + 1, Math.max(enabled.length - 1, 0)),
            )
          } else if (event.key === "ArrowUp") {
            event.preventDefault()
            setActive((was) => Math.max(was - 1, 0))
          } else if (event.key === "Enter") {
            event.preventDefault()
            const entry = enabled[current]
            if (entry) onPick(entry)
          }
        }}
        className="border-input bg-background focus-visible:ring-ring/50 w-full rounded-md border px-2 py-1 text-sm outline-none focus-visible:ring-2"
      />
      {entries === undefined ? (
        <p className="text-muted-foreground text-sm">{loadingMessage}</p>
      ) : matches.length === 0 ? (
        <p className="text-muted-foreground text-sm">{emptyMessage}</p>
      ) : (
        <ul
          aria-label={`${title} results`}
          className="max-h-64 overflow-y-auto rounded-md border"
        >
          {matches.map((entry) => {
            const highlighted = entry.id === activeId
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={entry.disabled}
                  aria-current={highlighted || undefined}
                  onMouseEnter={() => {
                    const index = enabled.findIndex(
                      (candidate) => candidate.id === entry.id,
                    )
                    if (index >= 0) setActive(index)
                  }}
                  onClick={() => onPick(entry)}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-3 px-2 py-1 text-left text-sm disabled:cursor-default disabled:opacity-50",
                    highlighted && "bg-accent",
                  )}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{entry.label}</span>
                    {entry.detail && (
                      <span className="text-muted-foreground block truncate text-xs">
                        {entry.detail}
                      </span>
                    )}
                  </span>
                  {entry.shortcut && (
                    <kbd className="text-muted-foreground shrink-0 text-xs">
                      {entry.shortcut}
                    </kbd>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </AppDialog>
  )
}
