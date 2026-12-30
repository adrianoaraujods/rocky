// What the search tool shows for a query while and after it is answered.
// Search matches lines containing the query, whatever the case, so an earlier
// answer already holds part (or all) of the next one.

import type { Text } from "@codemirror/state"
import type { SearchResult } from "@rocky/client"

/** The last answer the vault gave. */
export type SearchAnswer = { query: string } & (
  | { results: SearchResult[] }
  | { error: string }
)

export type SearchView =
  | { state: "idle" }
  | { state: "searching" }
  | { state: "error"; error: string }
  | { state: "none" }
  /** `partial` while the vault may still add to them. */
  | { state: "results"; results: SearchResult[]; partial: boolean }

/**
 * What to show for `query`, given the last `answer`. Only results that match
 * `query` are ever shown; those an earlier answer holds are shown at once.
 */
export function searchView(
  query: string,
  answer: SearchAnswer | undefined,
): SearchView {
  const wanted = query.trim()
  if (!wanted) return { state: "idle" }
  if (!answer) return { state: "searching" }
  const exact = answer.query === wanted
  if ("error" in answer)
    return exact
      ? { state: "error", error: answer.error }
      : { state: "searching" }
  const results = exact ? answer.results : narrow(answer.results, wanted)
  // Every line holding a longer query holds the shorter one inside it.
  const complete =
    exact || wanted.toLowerCase().includes(answer.query.toLowerCase())
  if (results.length > 0)
    return { state: "results", results, partial: !complete }
  return complete ? { state: "none" } : { state: "searching" }
}

function narrow(results: SearchResult[], query: string): SearchResult[] {
  const needle = query.toLowerCase()
  return results.flatMap(({ path, matches }) => {
    const kept = matches.filter(({ context }) =>
      context.toLowerCase().includes(needle),
    )
    return kept.length > 0 ? [{ path, matches: kept }] : []
  })
}

/** Part of a line, and whether it is the text searched for. */
export type Segment = { text: string; match: boolean; at: number }

/** How much of a line is kept before its first match. */
const LEAD = 32
/** How much of a line is shown at all. */
const LENGTH = 320

/**
 * `line` as the parts that match `query` and those that do not. The start of
 * a line whose first match is far in is cut, so the match is always in sight.
 */
export function excerpt(line: string, query: string): Segment[] {
  const ranges = matchRanges(line, query)
  let start = line.length - line.trimStart().length
  const first = ranges[0]?.[0] ?? start
  let cut = false
  if (first - start > LEAD) {
    // At a word, when there is one before the match.
    const from = first - LEAD
    const space = line.slice(from, first).search(/\s\S/)
    start = space === -1 ? from : from + space + 1
    cut = true
  }
  const stop = Math.min(line.length, start + LENGTH)
  const segments: Segment[] = []
  const add = (from: number, to: number, match: boolean) => {
    if (to > from)
      segments.push({ text: line.slice(from, to), match, at: from })
  }
  if (cut) segments.push({ text: "…", match: false, at: -1 })
  let done = start
  for (const [from, to] of ranges) {
    if (from >= stop) break
    add(done, from, false)
    add(from, to, true)
    done = to
  }
  add(done, stop, false)
  if (stop < line.length)
    segments.push({ text: "…", match: false, at: line.length })
  return segments
}

/** Where `line` holds `query`, whatever the case. */
function matchRanges(line: string, query: string): [number, number][] {
  const { folded, origin } = fold(line)
  const needle = foldText(query.trim())
  const ranges: [number, number][] = []
  if (!needle) return ranges
  let at = folded.indexOf(needle)
  while (at !== -1) {
    const end = at + needle.length
    ranges.push([origin[at], origin[end]])
    at = folded.indexOf(needle, end)
  }
  return ranges
}

/** A match to show in its note: the one-based line it was found on. */
export type MatchPlace = { line: number; query: string }

/** A match to show in a file with pages: the one-based page it is on. */
export type PagePlace = { page: number }

/**
 * Where the match is in `doc`, the note as the editor has it. That can be
 * ahead of what was searched, by edits or by how it counts lines, so it is the
 * match nearest to the line; with none left, the start of the line.
 */
export function matchIn(
  doc: Text,
  { line, query }: MatchPlace,
): { from: number; to: number } {
  const wanted = Math.min(Math.max(line, 1), doc.lines)
  for (let off = 0; off < doc.lines; off++)
    for (const number of off ? [wanted - off, wanted + off] : [wanted]) {
      if (number < 1 || number > doc.lines) continue
      const { from, text } = doc.line(number)
      const [first] = matchRanges(text, query)
      if (first) return { from: from + first[0], to: from + first[1] }
    }
  const { from } = doc.line(wanted)
  return { from, to: from }
}

/** `text` in lower case, a sigma that ends a word like any other. */
function foldText(text: string): string {
  return text.toLowerCase().replaceAll("ς", "σ")
}

/**
 * `text` in lower case, and where each of its units came from: some letters
 * change length (`İ`).
 */
function fold(text: string): { folded: string; origin: number[] } {
  let folded = ""
  const origin: number[] = []
  let at = 0
  for (const letter of text) {
    const lower = foldText(letter)
    for (let unit = 0; unit < lower.length; unit++) origin.push(at)
    folded += lower
    at += letter.length
  }
  origin.push(at)
  return { folded, origin }
}
