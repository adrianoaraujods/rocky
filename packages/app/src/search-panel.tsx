// Full-text search (issue #71): every note's content, with matching lines as
// context. Picking a result opens the note at the line that matches.

import type { Client, SearchMatch, SearchResult } from "@rocky/client"
import { Input } from "@rocky/ui/components/input"
import { SearchIcon } from "lucide-react"
import { Fragment, useEffect, useMemo, useRef, useState } from "react"

import {
  excerpt,
  type MatchPlace,
  type PagePlace,
  type SearchAnswer,
  type SearchView,
  searchView,
} from "./search-results.ts"
import { opensOnClick } from "./new-tab-click.ts"
import {
  count,
  fileNameOf,
  FileLabel,
  moveRowFocus,
  noteLabels,
  ToolError,
  ToolMessage,
  ToolPanel,
  ToolRow,
  ToolWaiting,
} from "./tool-panel.tsx"
import { useHeldWhilePressed } from "./use-pressed.ts"

export type SearchPanelProps = {
  client: Client
  /** This instance's query, owned by its layout tab. */
  query: string
  onQueryChange: (query: string) => void
  /** Whether this tool is the one showing: it searches only while it is. */
  active?: boolean
  /** Changes when the vault's content does, to search again. */
  revision?: number
  /** The focused note's path, marked among the results. */
  currentPath?: string
  /** Opens the file at `path`, at a match in it; `newTab` in a tab that stays. */
  onOpen: (
    path: string,
    place: MatchPlace | PagePlace,
    newTab?: boolean,
  ) => void
}

/** How long typing pauses before the vault is searched. */
const TYPING_DELAY_MS = 100
/** How many files show before more are asked for. */
const FILES_SHOWN = 100
/** How many of a file's lines show before the rest are asked for. */
const LINES_SHOWN = 5

const NONE: SearchResult[] = []

/** The match to show: its line in a note, its page in a PDF. */
function placeOf(match: SearchMatch, query: string): MatchPlace | PagePlace {
  return match.page === undefined
    ? { line: match.line, query }
    : { page: match.page }
}

/** Whether it is a file with pages, such as a PDF, and no note. */
const hasPages = ({ matches }: SearchResult) =>
  matches.some((match) => match.page !== undefined)

/** One full-text search tool instance. */
export function SearchPanel({
  client,
  query,
  onQueryChange,
  active = true,
  revision = 0,
  currentPath,
  onOpen,
}: SearchPanelProps) {
  const [answer, setAnswer] = useState<SearchAnswer>()
  // How many files were asked for, and for which query.
  const [more, setMore] = useState<{ query: string; files: number }>()
  // Enter came before the answer: the query whose first result to open.
  const openFirst = useRef<string>(undefined)
  const open = useRef(onOpen)
  useEffect(() => {
    open.current = onOpen
  }, [onOpen])
  const trimmed = query.trim()
  // One search at a time: while one runs, only the newest query waits for it,
  // so typing never queues up searches nobody wants any more.
  const running = useRef(false)
  const waiting = useRef<() => void>(undefined)

  useEffect(() => {
    if (!trimmed || !active) return
    let stale = false
    const search = async () => {
      running.current = true
      try {
        const results = await client.search(trimmed)
        if (stale) return
        setAnswer({ query: trimmed, results })
        const [first] = results
        if (openFirst.current === trimmed && first)
          open.current(first.path, placeOf(first.matches[0], trimmed))
        openFirst.current = undefined
      } catch (cause) {
        if (stale) return
        openFirst.current = undefined
        setAnswer({
          query: trimmed,
          error: `Search failed: ${String(cause)}`,
        })
      } finally {
        running.current = false
        const next = waiting.current
        waiting.current = undefined
        next?.()
      }
    }
    const start = () => void search()
    const timer = setTimeout(() => {
      if (running.current) waiting.current = start
      else start()
    }, TYPING_DELAY_MS)
    // A slower answer for an earlier query must not replace this one's.
    return () => {
      stale = true
      clearTimeout(timer)
      if (waiting.current === start) waiting.current = undefined
    }
    // A new revision means the vault changed, so what was read may be old.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [client, trimmed, active, revision])

  const view = useHeldWhilePressed(
    useMemo(() => searchView(trimmed, answer), [trimmed, answer]),
  )
  const found = view.state === "results" ? view.results : NONE
  const label = useMemo(
    () => noteLabels(found.map(({ path }) => path)),
    [found],
  )
  const listed = found.slice(
    0,
    more?.query === trimmed ? more.files : FILES_SHOWN,
  )
  const unlisted = found.length - listed.length
  const busy =
    view.state === "searching" || (view.state === "results" && view.partial)

  return (
    <ToolPanel
      label="Search"
      busy={busy}
      header={
        <>
          <span className="relative block w-full @2xl:max-w-md">
            <SearchIcon
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute inset-y-0 left-2 my-auto size-3.5"
            />
            <Input
              type="search"
              data-tool-input=""
              aria-label="Search notes"
              placeholder="Search notes…"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                openFirst.current = undefined
                if (!event.target.value.trim()) setAnswer(undefined)
                onQueryChange(event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === "ArrowDown") moveRowFocus(event)
                if (event.key !== "Enter" || !trimmed) return
                event.preventDefault()
                if (view.state === "results" && !view.partial) {
                  const [first] = view.results
                  onOpen(first.path, placeOf(first.matches[0], trimmed))
                } else if (busy) openFirst.current = trimmed
              }}
              className="h-7 pr-2 pl-7 focus-visible:ring-2"
            />
          </span>
          {trimmed && (
            <p
              aria-live="polite"
              className="text-muted-foreground min-h-4 min-w-0 truncate text-xs tabular-nums"
            >
              {summary(view)}
            </p>
          )}
        </>
      }
    >
      {view.state === "idle" && (
        <ToolMessage>
          Search the content of every note, and of PDFs when their text is on.
        </ToolMessage>
      )}
      {view.state === "searching" && <ToolWaiting>Searching…</ToolWaiting>}
      {view.state === "error" && <ToolError>{view.error}</ToolError>}
      {view.state === "none" && (
        <ToolMessage hint="Check the spelling, or try fewer words: a line has to contain the whole text.">
          No notes match “{trimmed}”.
        </ToolMessage>
      )}
      {view.state === "results" && (
        <ul aria-label="Search results" className="flex flex-col gap-1">
          {listed.map((result) => (
            <Result
              key={result.path}
              result={result}
              name={
                hasPages(result) ? fileNameOf(result.path) : label(result.path)
              }
              query={trimmed}
              current={result.path === currentPath}
              onOpen={onOpen}
            />
          ))}
          {unlisted > 0 && (
            <li>
              <ToolRow
                className="text-muted-foreground text-xs"
                onClick={() =>
                  setMore({
                    query: trimmed,
                    files: listed.length + FILES_SHOWN,
                  })
                }
              >
                Show more of the {count(unlisted, "other file")}
              </ToolRow>
            </li>
          )}
        </ul>
      )}
    </ToolPanel>
  )
}

/** How much was found, for the line under the query. */
function summary(view: SearchView): string {
  if (view.state !== "results") return ""
  const lines = view.results.reduce(
    (total, { matches }) => total + matches.length,
    0,
  )
  return `${count(lines, "line")} in ${count(view.results.length, "file")}`
}

/** One file, with the lines that match. */
function Result({
  result,
  name,
  query,
  current,
  onOpen,
}: {
  result: SearchResult
  name: string
  query: string
  current: boolean
  onOpen: SearchPanelProps["onOpen"]
}) {
  const [all, setAll] = useState(false)
  const { path, matches } = result
  const shown = all ? matches : matches.slice(0, LINES_SHOWN)
  const hidden = matches.length - shown.length
  return (
    <li>
      <ToolRow
        title={path}
        aria-current={current || undefined}
        {...opensOnClick((newTab, event) => {
          // On one of its lines, that line; else the first.
          const line = (event.target as Element).closest<HTMLElement>(
            "[data-match]",
          )
          onOpen(
            path,
            placeOf(matches[Number(line?.dataset.match ?? 0)], query),
            newTab,
          )
        })}
      >
        <span className="block font-medium">
          <FileLabel path={path} file={hasPages(result)} name={name} />
        </span>{" "}
        {shown.map((match, index) => (
          <span
            key={`${match.page ?? 0}:${match.line}`}
            data-match={index}
            className="mt-0.5 flex gap-2 text-xs"
          >
            <span className="text-muted-foreground min-w-11 shrink-0 tabular-nums">
              {match.page === undefined
                ? `Line ${match.line}`
                : `Page ${match.page}`}
            </span>{" "}
            <span className="line-clamp-2 min-w-0 break-words @2xl:line-clamp-1">
              {excerpt(match.context, query).map((part) => (
                <Fragment key={part.at}>
                  {part.match ? (
                    <mark className="rounded-xs">{part.text}</mark>
                  ) : (
                    part.text
                  )}
                </Fragment>
              ))}
            </span>
          </span>
        ))}
      </ToolRow>
      {hidden > 0 && (
        <ToolRow
          className="text-muted-foreground text-xs"
          aria-label={`Show ${count(hidden, "more line")} in ${name}`}
          onClick={() => setAll(true)}
        >
          Show {count(hidden, "more line")}
        </ToolRow>
      )}
    </li>
  )
}
