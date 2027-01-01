/** How many suggestions are shown for a word. */
export const MOST_SUGGESTIONS = 5

/** What a mistake costs, by how easily it is made. */
const ACCENT = 0.3
const DOUBLED = 0.7
const SWAPPED = 0.8
const OTHER = 1
/** Two words that were written as one. */
const SPACE = 1.2

const letters = (word: string) => [...word.normalize().toLowerCase()]
const bare = (letter: string) => letter.normalize("NFD").replace(/\p{M}/gu, "")

/** How far `word` is from what was meant: the mistakes made in it, summed. */
function distance(word: string, meant: string): number {
  const [from, to] = [letters(word), letters(meant)]
  // One row for each letter of `word`; the last two are enough.
  let above: number[] = []
  let row = [0, ...to.map((_, at) => (at + 1) * OTHER)]
  for (const [i, letter] of from.entries()) {
    const next = [(row[0] ?? 0) + OTHER]
    for (const [j, wanted] of to.entries()) {
      const same =
        letter === wanted ? 0 : bare(letter) === bare(wanted) ? ACCENT : OTHER
      const extra = letter === from[i - 1] ? DOUBLED : OTHER
      const missing =
        wanted === " " ? SPACE : wanted === to[j - 1] ? DOUBLED : OTHER
      const isSwapped = letter === to[j - 1] && wanted === from[i - 1]
      next.push(
        Math.min(
          (row[j] ?? 0) + same,
          (row[j + 1] ?? 0) + extra,
          (next[j] ?? 0) + missing,
          isSwapped ? (above[j - 1] ?? 0) + SWAPPED : Infinity,
        ),
      )
    }
    ;[above, row] = [row, next]
  }
  return row[to.length] ?? 0
}

/**
 * The likeliest of what the dictionaries suggest for `word`, best first. Each
 * list is in its dictionary's order, which decides between equals.
 */
export function rank(
  word: string,
  lists: readonly (readonly string[])[],
): string[] {
  const places = new Map<string, number>()
  for (const list of lists)
    for (const [place, suggestion] of list.entries())
      places.set(suggestion, Math.min(place, places.get(suggestion) ?? place))
  return [...places]
    .map(([suggestion, place]) => ({
      suggestion,
      place,
      far: distance(word, suggestion),
    }))
    .toSorted((one, other) => one.far - other.far || one.place - other.place)
    .slice(0, MOST_SUGGESTIONS)
    .map(({ suggestion }) => suggestion)
}
