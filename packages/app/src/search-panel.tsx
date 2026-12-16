// Full-text search (issue #71): every note's content, with matching lines as
// context. Picking a result opens the note through the app's normal navigation.

import type { Client, SearchResult } from "@rocky/client"
import { useEffect, useState } from "react"

import { noteNameOf } from "./layout.ts"

export type SearchPanelProps = {
  client: Client
  /** This instance's query, owned by its layout tab. */
  query: string
  onQueryChange: (query: string) => void
  /** Opens the note at `path` in a main-zone tab. */
  onOpen: (path: string) => void
}

/** One full-text search tool instance. */
export function SearchPanel({
  client,
  query,
  onQueryChange,
  onOpen,
}: SearchPanelProps) {
  const [results, setResults] = useState<SearchResult[]>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const trimmed = query.trim()

  useEffect(() => {
    if (!trimmed) return
    let stale = false
    client.search(trimmed).then(
      (found) => {
        if (stale) return
        setResults(found)
        setLoading(false)
      },
      (cause: unknown) => {
        if (stale) return
        setLoading(false)
        setError(`Search failed: ${String(cause)}`)
      },
    )
    // A slower answer for an earlier query must not replace this one's.
    return () => {
      stale = true
    }
  }, [client, trimmed])

  function changeQuery(next: string) {
    onQueryChange(next)
    setResults(undefined)
    setError(undefined)
    setLoading(Boolean(next.trim()))
  }

  return (
    <section
      aria-label="Search"
      className="flex w-72 shrink-0 flex-col overflow-hidden border-r text-sm"
    >
      <div className="border-b p-2">
        <input
          type="search"
          aria-label="Search notes"
          placeholder="Search notes…"
          value={query}
          onChange={(event) => changeQuery(event.target.value)}
          className="border-input bg-background focus-visible:ring-ring/50 w-full rounded-md border px-2 py-1 outline-none focus-visible:ring-2"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {!trimmed && (
          <p className="text-muted-foreground px-2 py-1">
            Search the content of every note, and of PDFs when their text is on.
          </p>
        )}
        {loading && (
          <p className="text-muted-foreground px-2 py-1">Searching…</p>
        )}
        {error && (
          <p role="alert" className="text-destructive px-2 py-1">
            {error}
          </p>
        )}
        {!loading && !error && results?.length === 0 && (
          <p className="text-muted-foreground px-2 py-1">
            No notes match “{trimmed}”.
          </p>
        )}
        {!error && results && results.length > 0 && (
          <ul aria-label="Search results" className="space-y-1">
            {results.map((result) => (
              <li key={result.path}>
                <button
                  type="button"
                  title={result.path}
                  onClick={() => onOpen(result.path)}
                  className="hover:bg-muted/50 block w-full rounded-md px-2 py-1 text-left"
                >
                  <span className="block font-medium">
                    {result.matches.some((match) => match.page !== undefined)
                      ? result.path.slice(result.path.lastIndexOf("/") + 1)
                      : noteNameOf(result.path)}
                  </span>
                  <span className="text-muted-foreground block truncate text-xs">
                    {result.path}
                  </span>
                  {result.matches.map((match) => (
                    <span
                      key={`${match.page ?? 0}:${match.line}`}
                      className="mt-1 block"
                    >
                      <span className="text-muted-foreground mr-1 text-xs">
                        {match.page === undefined
                          ? `Line ${match.line}`
                          : `Page ${match.page}`}
                      </span>
                      <span className="block break-words text-xs">
                        {match.context}
                      </span>
                    </span>
                  ))}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
