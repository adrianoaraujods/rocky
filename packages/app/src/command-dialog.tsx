import { AppDialog, type AppDialogProps } from "@rocky/ui/components/dialog"
import { Input } from "@rocky/ui/components/input"
import { Kbd } from "@rocky/ui/components/kbd"
import { cn } from "@rocky/ui/lib/utils"
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { type EntryMatch, matchEntry, type Range } from "./entry-match.ts"
import { asksNewTab, opensOnClick } from "./new-tab-click.ts"

/** One keyboard-reachable action or destination in a `CommandDialog`. */
export type CommandDialogEntry = {
  id: string
  label: string
  /** Extra text the filter matches, such as an alias or command category. */
  keywords?: string[]
  detail?: string
  /** Shown before the label. */
  icon?: ReactNode
  shortcut?: string
  disabled?: boolean
  /** Stays on the list whatever is typed, after the entries that match. */
  always?: boolean
}

export type CommandListProps = {
  inputLabel: string
  /** The accessible name of the results. */
  listLabel: string
  /** `undefined` while the entries are being loaded. */
  entries: CommandDialogEntry[] | undefined
  /** More entries, or more text to find them by, are on their way. */
  loading?: boolean
  /** Said meanwhile: in place of the results, or quietly under them. */
  loadingMessage?: string
  /** An entry for the text typed itself, which comes first. */
  entryFor?: (query: string) => CommandDialogEntry | undefined
  /** Shown in the empty filter, in place of its label. */
  placeholder?: string
  /** Said when nothing matches, followed by what was typed. */
  emptyMessage: string
  /** What to try when nothing matches. */
  emptyHint?: string
  /** Receives the filter field, for the dialog to focus. */
  inputRef?: RefObject<HTMLInputElement | null>
  /** Shown between the filter and the results. */
  children?: ReactNode
  /** `newTab`: with Ctrl, Cmd on a Mac, or the middle button. */
  onPick: (entry: CommandDialogEntry, newTab: boolean) => void
}

export type CommandDialogProps = Omit<
  CommandListProps,
  "inputRef" | "listLabel" | "children"
> & {
  open: boolean
  title: string
  /** Overrides where focus goes after a command closes the dialog. */
  finalFocus?: AppDialogProps["finalFocus"]
  onOpenChange: (open: boolean) => void
}

/** Rows drawn at once: a big vault must not make opening slow. */
const SHOWN = 200
const PAGE = 8

/** The row each key leads to from row `at`, of rows 0 to `last`. */
const MOVES = {
  ArrowDown: (at: number, last: number) => (at === last ? 0 : at + 1),
  ArrowUp: (at: number, last: number) => (at === 0 ? last : at - 1),
  PageDown: (at: number, last: number) => Math.min(at + PAGE, last),
  PageUp: (at: number) => Math.max(at - PAGE, 0),
}
type MoveKey = keyof typeof MOVES

/** Moves, and the Enter after them. */
type EarlyKeys = { moves: MoveKey[]; enter?: { newTab: boolean } }

/**
 * A filtered, keyboard-first list in a modal dialog, such as the command
 * palette. Hosts mount it fresh for each opening, which resets the filter and
 * highlight.
 */
export function CommandDialog({
  open,
  title,
  finalFocus,
  onOpenChange,
  ...list
}: CommandDialogProps) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <CommandDialogFrame
      open={open}
      title={title}
      input={input}
      finalFocus={finalFocus}
      onOpenChange={onOpenChange}
    >
      <CommandList {...list} inputRef={input} listLabel={`${title} results`} />
    </CommandDialogFrame>
  )
}

/** The dialog around a `CommandList`: at once, in one place, ready to type in. */
export function CommandDialogFrame({
  input,
  onReady,
  ...props
}: Pick<
  AppDialogProps,
  "open" | "title" | "finalFocus" | "onOpenChange" | "children"
> & {
  input: RefObject<HTMLInputElement | null>
  /** The filter has the keyboard; it may be said more than once. */
  onReady?: () => void
}) {
  // Base UI gives the focus in the next frame, and the keys pressed before that
  // would go to what is behind the dialog. It asks where to already now.
  const focusNow = () => {
    if (!input.current) return true
    input.current.focus()
    onReady?.()
    return false
  }
  return (
    <AppDialog
      {...props}
      instant
      placement="top"
      initialFocus={focusNow}
      className="max-w-lg"
    />
  )
}

/**
 * A filter and its results. The filter keeps focus: arrows move through the
 * enabled entries, wrapping at the ends, and Enter picks the highlighted one,
 * which is the best match until the user moves. Pressed while there is nothing
 * to pick yet, these keys wait for it, unless the user goes on typing.
 */
export function CommandList({
  inputLabel,
  listLabel,
  entries,
  loading = entries === undefined,
  emptyMessage,
  emptyHint,
  loadingMessage = "Loading…",
  inputRef,
  entryFor,
  placeholder = `${inputLabel}…`,
  children,
  onPick,
}: CommandListProps) {
  const [query, setQuery] = useState("")
  // Kept by id, so that entries still arriving don't move the highlight.
  const [chosen, setChosen] = useState<string>()
  // The entries on show, and the highlighted one of those before them.
  const [listed, setListed] = useState(entries)
  const [held, setHeld] = useState<Held>()
  const listId = useId()
  const list = useRef<HTMLUListElement>(null)
  // The keys that came before there was anything to pick.
  const early = useRef<EarlyKeys>(undefined)

  const matches = useMemo(() => {
    const found = hold(rank(listed ?? [], query), held)
    const own = entryFor?.(query)
    return own ? [{ entry: own, match: UNMARKED }, ...found] : found
  }, [listed, query, held, entryFor])
  const shown = matches.slice(0, SHOWN)
  const enabled = shown.filter(({ entry }) => !entry.disabled)
  const current = Math.max(
    enabled.findIndex(({ entry }) => entry.id === (chosen ?? held?.id)),
    0,
  )
  const active = enabled[current]?.entry
  const nothing = !matches.some(({ entry }) => !entry.always)
  const activeIndex = active
    ? shown.findIndex(({ entry }) => entry.id === active.id)
    : -1
  // New entries arrive around the highlighted one, which stays in its place:
  // Enter opens what was highlighted when the user reached for it.
  if (entries !== listed) {
    setListed(entries)
    setHeld(active && { id: active.id, index: activeIndex })
  }
  useEffect(() => {
    // jsdom has no layout, and no scrollIntoView.
    list.current?.children[activeIndex]?.scrollIntoView?.({ block: "nearest" })
  }, [activeIndex])
  // Before the next key, which goes on from where these lead.
  useLayoutEffect(() => {
    const keys = early.current
    if (!keys || (!active && loading)) return
    early.current = undefined
    const last = enabled.length - 1
    const to = keys.moves.reduce((at, key) => MOVES[key](at, last), current)
    const entry = enabled[to]?.entry
    if (!entry) return
    if (keys.moves.length > 0) setChosen(entry.id)
    if (keys.enter) onPick(entry, keys.enter.newTab)
  }, [active, current, early, enabled, loading, onPick])

  function move(key: MoveKey) {
    if (!active && loading) {
      // An Enter before it is taken back.
      early.current = { moves: [...(early.current?.moves ?? []), key] }
      return
    }
    early.current = undefined
    setChosen(enabled[MOVES[key](current, enabled.length - 1)]?.entry.id)
  }

  function onKeyDown(event: KeyboardEvent) {
    // Enter and the arrows belong to an input method while it composes.
    if (event.nativeEvent.isComposing) return
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
      case "PageDown":
      case "PageUp":
        move(event.key)
        break
      case "Enter":
        if (active) onPick(active, asksNewTab(event))
        // Not the Enter that opened the dialog, still held down.
        else if (loading && !event.repeat)
          early.current = {
            moves: early.current?.moves ?? [],
            enter: { newTab: asksNewTab(event) },
          }
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <>
      <Input
        ref={inputRef}
        aria-label={inputLabel}
        aria-controls={listId}
        aria-activedescendant={active && `${listId}-${activeIndex}`}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={query}
        className="shrink-0"
        onChange={(event) => {
          early.current = undefined
          setQuery(event.target.value)
          setChosen(undefined)
          setHeld(undefined)
          if (list.current) list.current.scrollTop = 0
        }}
        onKeyDown={onKeyDown}
      />
      {children}
      {nothing &&
        (loading ? (
          <p className="text-muted-foreground px-2 py-1 text-sm">
            {loadingMessage}
          </p>
        ) : (
          <div aria-live="polite" className="px-2 py-1 text-sm">
            <p className="break-words">
              <span>{emptyMessage}</span>
              {query.trim() && ` “${query.trim()}”`}
            </p>
            {emptyHint && (
              <p className="text-muted-foreground text-xs">{emptyHint}</p>
            )}
          </div>
        ))}
      {shown.length > 0 && (
        <ul
          ref={list}
          id={listId}
          aria-label={listLabel}
          className="min-h-0 flex-1 overflow-y-auto rounded-md border p-1"
        >
          {shown.map(({ entry, match }, index) => {
            const highlighted = index === activeIndex
            return (
              <li key={entry.id}>
                <button
                  id={`${listId}-${index}`}
                  type="button"
                  // Out of the tab order: the filter takes the keys.
                  tabIndex={-1}
                  disabled={entry.disabled}
                  aria-current={highlighted || undefined}
                  onMouseMove={(event) => {
                    // The list scrolling under a still pointer is not a move.
                    if (event.movementX === 0 && event.movementY === 0) return
                    if (!entry.disabled) setChosen(entry.id)
                  }}
                  {...opensOnClick((newTab) => onPick(entry, newTab))}
                  // Keep focus, and with it the keyboard, in the filter.
                  onMouseDown={(event) => event.preventDefault()}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-3 rounded-sm px-2 py-1 text-left text-sm disabled:cursor-default disabled:opacity-50",
                    highlighted &&
                      "bg-accent text-accent-foreground ring-border ring-1 ring-inset",
                  )}
                >
                  {entry.icon && (
                    <span className="mt-0.5 flex shrink-0 self-start">
                      {entry.icon}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate" title={entry.label}>
                      <Marked text={entry.label} ranges={match.label} />
                      {match.keyword && (
                        <>
                          {" "}
                          <span className="text-muted-foreground text-xs">
                            {match.keyword}
                          </span>
                        </>
                      )}
                    </span>
                    {entry.detail && (
                      <span
                        className="text-muted-foreground block truncate text-xs"
                        title={entry.detail}
                      >
                        <Marked text={entry.detail} ranges={match.detail} />
                      </span>
                    )}
                  </span>
                  {entry.shortcut && <Kbd>{entry.shortcut}</Kbd>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {loading && !nothing && (
        <p className="text-muted-foreground px-2 text-xs">{loadingMessage}</p>
      )}
      {matches.length > SHOWN && (
        <p className="text-muted-foreground px-2 text-xs">
          Showing the first {SHOWN} of {matches.length}. Type more to narrow
          them down.
        </p>
      )}
    </>
  )
}

type Match = { entry: CommandDialogEntry; match: EntryMatch }

/** For an entry shown whatever it matches. */
const UNMARKED: EntryMatch = { score: 0, label: [], detail: [] }

/** An entry and the row it keeps. */
type Held = { id: string; index: number }

/** `matches` with the held one, when it still is one, in its own row. */
function hold(matches: Match[], held: Held | undefined): Match[] {
  const match = matches.find(({ entry }) => entry.id === held?.id)
  if (!held || !match) return matches
  const others = matches.filter((other) => other !== match)
  return others.toSpliced(held.index, 0, match)
}

/** The entries that match, best first; as given while nothing is typed. */
function rank(entries: CommandDialogEntry[], query: string): Match[] {
  const matches: Match[] = []
  const rest: typeof matches = []
  for (const entry of entries) {
    const match = matchEntry(entry, query)
    if (match) matches.push({ entry, match })
    else if (entry.always) {
      rest.push({ entry, match: UNMARKED })
    }
  }
  if (query.trim()) {
    matches.sort(
      (a, b) =>
        Number(a.entry.disabled ?? false) - Number(b.entry.disabled ?? false) ||
        a.match.score - b.match.score,
    )
  }
  return [...matches, ...rest]
}

/** A text with the matched characters marked. */
function Marked({ text, ranges }: { text: string; ranges: Range[] }) {
  if (ranges.length === 0) return text
  const parts: ReactNode[] = []
  let from = 0
  for (const { start, end } of ranges) {
    parts.push(
      text.slice(from, start),
      <mark
        key={start}
        className="text-foreground bg-transparent font-semibold underline underline-offset-2"
      >
        {text.slice(start, end)}
      </mark>,
    )
    from = end
  }
  parts.push(text.slice(from))
  return parts
}
