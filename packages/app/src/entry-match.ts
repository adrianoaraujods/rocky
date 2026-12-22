/** Text to search in: what a list shows for an entry, best field first. */
export type Searchable = {
  label: string
  detail?: string
  /** Text that finds the entry without being shown. */
  keywords?: readonly string[]
}

/** A stretch of a text, from `start` up to `end`. */
export type Range = { start: number; end: number }

export type EntryMatch = {
  /** Lower is better. */
  score: number
  label: Range[]
  detail: Range[]
  /** The keyword that matched, when nothing on show explains the match. */
  keyword?: string
}

const NO_MATCH = Number.POSITIVE_INFINITY

/** Where `word` sits in `text`, at the start of a word when it can. */
function find(text: string, word: string): number {
  const lower = text.toLowerCase()
  const first = lower.indexOf(word)
  for (let at = first; at >= 0; at = lower.indexOf(word, at + 1)) {
    if (startsWord(lower, at)) return at
  }
  return first
}

function startsWord(text: string, at: number): boolean {
  return at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1])
}

/** How well `word` is found in `text`: whole, at its start, at a word, inside. */
function closeness(text: string, word: string): number {
  const at = find(text, word)
  if (at < 0) return NO_MATCH
  if (at === 0) return text.length === word.length ? 0 : 1
  return startsWord(text.toLowerCase(), at) ? 2 : 3
}

/** A match in the label beats an equally close one in a keyword or the detail. */
function scoreOf(entry: Searchable, word: string): number {
  return Math.min(
    closeness(entry.label, word) * 3,
    ...(entry.keywords ?? []).map((text) => closeness(text, word) * 3 + 1),
    closeness(entry.detail ?? "", word) * 3 + 2,
  )
}

function rangesOf(text: string, words: readonly string[]): Range[] {
  // Lower-casing a few letters changes their length; offsets would be wrong.
  if (text.toLowerCase().length !== text.length) return []
  const found = words
    .map((word) => ({ start: find(text, word), end: 0, length: word.length }))
    .filter(({ start }) => start >= 0)
    .map(({ start, length }) => ({ start, end: start + length }))
    .toSorted((a, b) => a.start - b.start)
  const merged: Range[] = []
  for (const range of found) {
    const last = merged.at(-1)
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
    } else merged.push(range)
  }
  return merged
}

/**
 * Matches an entry against what was typed: the whole query somewhere in it, or
 * failing that each of its words. Undefined when it does not match.
 */
export function matchEntry(
  entry: Searchable,
  query: string,
): EntryMatch | undefined {
  const phrase = query.trim().toLowerCase()
  if (!phrase) return { score: 0, label: [], detail: [] }

  let words = [phrase]
  let score = scoreOf(entry, phrase)
  if (score === NO_MATCH) {
    words = phrase.split(/\s+/)
    // Any whole-phrase match comes before every match by separate words.
    score = words.reduce((sum, word) => sum + scoreOf(entry, word), 100)
    if (score === NO_MATCH) return undefined
  }

  const label = rangesOf(entry.label, words)
  const detail = rangesOf(entry.detail ?? "", words)
  const unexplained = words.find(
    (word) => find(entry.label, word) < 0 && find(entry.detail ?? "", word) < 0,
  )
  const keyword =
    unexplained === undefined
      ? undefined
      : entry.keywords?.find((text) => find(text, unexplained) >= 0)
  return { score, label, detail, ...(keyword ? { keyword } : {}) }
}
