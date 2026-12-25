/**
 * Where the rows and columns a file had are now, after some were added,
 * removed or moved. What a file says about ranges of cells (a rule, a print
 * area) is moved by this when it is written.
 */

/** `length` lines, from line `from` of the file on, that are at `at` now. */
export type Run = { from: number; at: number; length: number }

export type Lines = { rows: Run[]; columns: Run[] }

/** Lines from the first to the last, both included. */
export type Span = { start: number; end: number }

export type MovedSpan = Span & {
  /** The first and last line of the file that is left of it. */
  first: number
  last: number
}

/** The line that line `line` of the file is now, or nothing once it is removed. */
export function lineNow(runs: readonly Run[], line: number) {
  const run = runs.find(
    ({ from, length }) => line >= from && line < from + length,
  )
  return run && line - run.from + run.at
}

/** The line of the file that is at `at` now, or nothing for an added one. */
export function lineInFile(runs: readonly Run[], at: number) {
  return lineNow(turned(runs), at)
}

const turned = (runs: readonly Run[]) =>
  runs.map(({ from, at, length }) => ({ from: at, at: from, length }))

/** The parts of the runs that `span` has, in the file's order. */
function partsIn(runs: readonly Run[], { start, end }: Span): Run[] {
  return runs
    .flatMap((run) => {
      const from = Math.max(start, run.from)
      const length = Math.min(end + 1, run.from + run.length) - from
      return length > 0 ? [{ from, at: from - run.from + run.at, length }] : []
    })
    .toSorted((a, b) => a.from - b.from)
}

/**
 * Lines of the file, `max` being all there can be, as they are now: with
 * those added between them, without those removed. Nothing when none is left,
 * or when they were moved apart.
 */
export function spanNow(
  runs: readonly Run[],
  span: Span,
  max: number,
): MovedSpan | undefined {
  const parts = partsIn(runs, span)
  const head = parts[0]
  const tail = parts.at(-1)
  if (!head || !tail) return undefined
  const isInOrder = parts.every(
    (part, index) => index === 0 || part.at > (parts[index - 1]?.at ?? 0),
  )
  const now = { start: head.at, end: tail.at + tail.length - 1 }
  const inside = partsIn(turned(runs), now)
  const count = (each: readonly Run[]) =>
    each.reduce((sum, { length }) => sum + length, 0)
  if (!isInOrder || count(inside) !== count(parts)) return undefined
  const isToTheEnd = span.end === max - 1
  return {
    // All rows are all rows, whichever were added.
    start: isToTheEnd && span.start === 0 ? 0 : now.start,
    end: isToTheEnd ? max - 1 : now.end,
    first: head.from,
    last: tail.from + tail.length - 1,
  }
}

/** The lines of the file that are within `span` now, and those between them. */
export function spanInFile(runs: readonly Run[], span: Span): Span | undefined {
  const parts = partsIn(turned(runs), span)
  if (parts.length === 0) return undefined
  return {
    start: Math.min(...parts.map(({ at }) => at)),
    end: Math.max(...parts.map(({ at, length }) => at + length - 1)),
  }
}

/**
 * The runs for lines that each say which one of the file they are (nothing for
 * an added one). The file's from `rest` on, up to `max`, say nothing: they
 * come after all others.
 */
export function runsOf(
  lines: readonly (number | undefined)[],
  rest: number,
  max: number,
): Run[] {
  const runs: Run[] = []
  lines.forEach((line, at) => {
    if (line === undefined) return
    const run = runs.at(-1)
    if (run && line === run.from + run.length && at === run.at + run.length)
      run.length++
    else runs.push({ from: line, at, length: 1 })
  })
  const run = runs.at(-1)
  const end = run ? run.at + run.length : 0
  const length = max - Math.max(rest, end)
  if (run && run.from + run.length === rest) run.length += length
  else runs.push({ from: rest, at: end, length })
  return runs
}
