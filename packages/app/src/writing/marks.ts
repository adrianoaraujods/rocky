import type { Change } from "../text-merge.ts"

// What the Format items of the writing menu change in a note's text. How each
// syntax writes its formats is in `markdown.ts` and `typst.ts`, which also read
// where a note has them.

export type Format =
  | "bold"
  | "italic"
  | "strikethrough"
  | "highlight"
  | "code"
  | "math"
  | "comment"

export const FORMATS: readonly Format[] = [
  "bold",
  "italic",
  "strikethrough",
  "highlight",
  "code",
  "math",
  "comment",
]

export const COLORS = [
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
] as const
export type Color = (typeof COLORS)[number]

export type Range = { from: number; to: number }

/** Formatted text, with the length of what is written on either side of it. */
export type Mark = Range & {
  format: Format
  open: number
  close: number
  /** The colour of a highlight: none is the default one. */
  color?: Color | "other"
  /** Where backslashes were added in the text, which go with the marks. */
  escapes?: number[]
}

/** What is not cut: a link, an escape, a call. `inner` can be formatted. */
export type Atom = Range & { inner?: Range[] }

/** What is written around a text; `escapes` are places in it for backslashes. */
export type Wrap = { open: string; close: string; escapes?: number[] }

export type Syntax = {
  /** Undefined when `text` cannot have the format there. */
  wrap(
    format: Format,
    text: string,
    around: { before: string; after: string },
    color?: Color,
  ): Wrap | undefined
  /** The marks that have nothing between them but the cursor. */
  emptyAt(text: string, at: number, format: Format): Mark | undefined
  /** Whether text in `mark` can be parted from the rest of it at `at`. */
  parts?(text: string, mark: Mark, at: number): boolean
  /** Reads a changed text, to check that it says what was meant. */
  reread?(text: string): Reading
}

export type Reading = {
  text: string
  marks: Mark[]
  atoms: Atom[]
  /** What is no text to format: blocks of code, the bars of a table. */
  excluded: Range[]
  /** Blocks whose lines are no paragraphs, such as code and tables. */
  fixed: Range[]
  /** In a Typst note, the calls that make a text a quote. */
  quotes?: { whole: Range; inner: Range }[]
  /** Where the note's text starts, after its properties. */
  start: number
  /** The length of what makes a line a list item, a heading or a quote. */
  prefix(line: string): number
  /** Where a text ends that has something else at its end, as a label. */
  trimmed(text: string): number
  syntax: Syntax
}

/** Formats whose text is not read as markup. */
const VERBATIM = new Set<Format>(["code", "math", "comment"])

const overlaps = (a: Range, b: Range) => a.from < b.to && b.from < a.to
const contains = (a: Range, b: Range) => a.from <= b.from && a.to >= b.to
const inside = (mark: Mark): Range => ({
  from: mark.from + mark.open,
  to: mark.to - mark.close,
})
const union = (a: Range, b: Range): Range => ({
  from: Math.min(a.from, b.from),
  to: Math.max(a.to, b.to),
})

/** `range` without what is in `cuts`. */
export function subtract(range: Range, cuts: readonly Range[]): Range[] {
  let parts = [range]
  for (const cut of cuts)
    parts = parts.flatMap((part) =>
      overlaps(part, cut)
        ? [
            { from: part.from, to: cut.from },
            { from: cut.to, to: part.to },
          ].filter(({ from, to }) => from < to)
        : [part],
    )
  return parts
}

function trim(text: string, { from, to }: Range): Range {
  const part = text.slice(from, to)
  const start = from + part.length - part.trimStart().length
  return { from: start, to: Math.max(start, from + part.trimEnd().length) }
}

/** `text` with `changes` made, which are all places in it as it is. */
export function changed(text: string, changes: readonly Change[]): string {
  let result = ""
  let at = 0
  for (const { from, to, insert } of changes.toSorted(
    (a, b) => a.from - b.from,
  )) {
    result += text.slice(at, from) + insert
    at = Math.max(at, to)
  }
  return result + text.slice(at)
}

/** Where the start (`side` 1) or the end (-1) of some text is after `changes`. */
export function moved(
  at: number,
  changes: readonly Change[],
  side: 1 | -1,
): number {
  let by = 0
  for (const { from, to, insert } of changes) {
    if (from > at || (from === at && to === at && side < 0)) continue
    if (to <= at) by += insert.length - (to - from)
    else if (from < at || side > 0)
      by += (side > 0 ? insert.length : 0) - (at - from)
  }
  return at + by
}

/** The runs of text in `selection`, one for each line of each paragraph. */
export function runsOf(reading: Reading, selection: Range): Range[] {
  const { text } = reading
  const runs: Range[] = []
  let at = Math.max(selection.from, reading.start)
  while (at < selection.to) {
    const lineStart = text.lastIndexOf("\n", at - 1) + 1
    const end = text.indexOf("\n", at)
    const lineEnd = end < 0 ? text.length : end
    const line = text.slice(lineStart, lineEnd)
    const from = Math.max(at, lineStart + reading.prefix(line))
    const to = Math.min(selection.to, lineStart + reading.trimmed(line))
    if (from < to)
      for (const part of subtract({ from, to }, reading.excluded)) {
        const run = trim(text, part)
        if (run.from < run.to) runs.push(run)
      }
    at = lineEnd + 1
  }
  return runs
}

/** `run` with the whole of what it cuts that has to stay whole. */
function fitted(reading: Reading, run: Range, format: Format): Range {
  let fit = run
  for (let grown = true; grown; ) {
    const before = fit
    for (const atom of reading.atoms)
      if (
        overlaps(atom, fit) &&
        !contains(fit, atom) &&
        !atom.inner?.some((inner) => contains(inner, fit))
      )
        fit = union(fit, atom)
    for (const mark of reading.marks) {
      if (!overlaps(mark, fit) || contains(fit, mark)) continue
      if (VERBATIM.has(mark.format)) {
        if (mark.format !== format) fit = union(fit, mark)
        continue
      }
      // An end within the marks themselves goes beside them.
      const inner = inside(mark)
      let { from, to } = fit
      if (from > mark.from && from < inner.from) from = inner.from
      if (from > inner.to) from = mark.to
      if (to < mark.to && to > inner.to) to = inner.to
      if (to < inner.from) to = mark.from
      if (from < to) fit = { from, to }
      if (VERBATIM.has(format) && !contains(inner, fit)) fit = union(fit, mark)
    }
    grown = fit.from !== before.from || fit.to !== before.to
  }
  return fit
}

/** The marks of all formats, but not what is between them. */
const markers = (marks: readonly Mark[]): Range[] =>
  marks.flatMap((mark) => {
    const { from, to } = inside(mark)
    return [
      { from: mark.from, to: from },
      { from: to, to: mark.to },
    ]
  })

/** The marks that give `run` a format, if it has it from end to end. */
function givenBy(reading: Reading, run: Range, of: (mark: Mark) => boolean) {
  const marks = reading.marks.filter((mark) => of(mark) && overlaps(mark, run))
  const rest = subtract(run, [...marks, ...markers(reading.marks)])
  return marks.length > 0 &&
    rest.every(({ from, to }) => !reading.text.slice(from, to).trim())
    ? marks
    : undefined
}

const sameAs =
  (format: Format, color: Color | undefined) =>
  (mark: Mark): boolean =>
    mark.format === format && (format !== "highlight" || mark.color === color)

/** The mark with the cursor in it, the innermost of those. */
function markAt(reading: Reading, at: number, of: (mark: Mark) => boolean) {
  return reading.marks
    .filter((mark) => {
      const { from, to } = inside(mark)
      return of(mark) && from <= at && to >= at
    })
    .toSorted((a, b) => a.to - a.from - (b.to - b.from))[0]
}

/** The mark of `format` that the cursor is in, empty ones too. */
const formatAt = (reading: Reading, at: number, format: Format) =>
  reading.syntax.emptyAt(reading.text, at, format) ??
  markAt(reading, at, (mark) => mark.format === format)

function unwrapped(mark: Mark): Change[] {
  const { from, to } = inside(mark)
  return [
    { from: mark.from, to: from, insert: "" },
    ...(mark.escapes ?? []).map((at) => ({ from: at, to: at + 1, insert: "" })),
    { from: to, to: mark.to, insert: "" },
  ]
}

/** Takes `marks` off `run`, but leaves them on what is beside it when asked. */
function removed(
  { text, marks: all, atoms, syntax }: Reading,
  marks: readonly Mark[],
  run: Range,
  keepRest: boolean,
): Change[] {
  // The inner ones are closed first, and opened again last.
  const inwards = marks.toSorted((a, b) => b.to - b.from - (a.to - a.from))
  const parts = (mark: Mark, at: number) =>
    keepRest &&
    !VERBATIM.has(mark.format) &&
    (syntax.parts?.(text, mark, at) ?? true) &&
    ![...all.filter((one) => !marks.includes(one)), ...atoms].some(
      (one) => contains(mark, one) && one.from < at && one.to > at,
    )
  const signs = markers(all)
  const hasText = (range: Range) =>
    subtract(range, signs).some(({ from, to }) => text.slice(from, to).trim())
  const changes: Change[] = []
  const opened: Change[] = []
  for (const mark of inwards.toReversed()) {
    const inner = inside(mark)
    const before = trim(text, {
      from: inner.from,
      to: Math.max(inner.from, run.from),
    })
    const after = trim(text, {
      from: Math.min(inner.to, run.to),
      to: inner.to,
    })
    const hasBefore = hasText(before)
    const hasAfter = hasText(after)
    if (
      (!hasBefore && !hasAfter) ||
      (hasBefore && !parts(mark, before.to)) ||
      (hasAfter && !parts(mark, after.from))
    ) {
      changes.push(...unwrapped(mark))
      continue
    }
    const open = { from: mark.from, to: inner.from }
    const close = { from: inner.to, to: mark.to }
    changes.push(
      hasBefore
        ? {
            from: before.to,
            to: before.to,
            insert: text.slice(close.from, close.to),
          }
        : { ...open, insert: "" },
    )
    if (hasAfter)
      opened.unshift({
        from: after.from,
        to: after.from,
        insert: text.slice(open.from, open.to),
      })
    else changes.push({ ...close, insert: "" })
  }
  return [...changes, ...opened]
}

/** `run` in parts that do not cross the marks of other formats. */
function uncrossed(reading: Reading, run: Range, format: Format): Range[] {
  const crossed = reading.marks.find(
    (mark) =>
      mark.format !== format &&
      !VERBATIM.has(mark.format) &&
      overlaps(mark, run) &&
      !contains(run, mark) &&
      !contains(inside(mark), run),
  )
  if (!crossed) return [run]
  const inner = inside(crossed)
  const parts =
    run.from <= crossed.from
      ? [
          { from: run.from, to: crossed.from },
          { from: inner.from, to: Math.min(run.to, inner.to) },
        ]
      : [
          { from: Math.max(run.from, inner.from), to: inner.to },
          { from: crossed.to, to: run.to },
        ]
  return parts
    .map((part) => trim(reading.text, part))
    .filter(({ from, to }) => from < to)
    .flatMap((part) => uncrossed(reading, part, format))
}

/** Text without what in it is no markup, for its brackets to be counted. */
function markupOf({ text, marks }: Reading, run: Range): string {
  let result = text.slice(run.from, run.to)
  for (const { format, from, to } of marks)
    if (VERBATIM.has(format) && contains(run, { from, to }))
      result =
        result.slice(0, from - run.from) +
        " ".repeat(to - from) +
        result.slice(to - run.from)
  return result
}

function wrapped(
  reading: Reading,
  runs: readonly Range[],
  format: Format,
  color: Color | undefined,
): { changes: Change[]; done: Range[] } | undefined {
  const { text, marks, syntax } = reading
  const same = marks.filter((mark) => mark.format === format)
  const changes: Change[] = []
  const parts: Range[] = []
  const replaced = new Set<Mark>()
  for (const run of runs) {
    if (givenBy(reading, run, sameAs(format, color))) continue
    const around = same.find((mark) => contains(inside(mark), run))
    if (around) {
      // Another colour of highlight.
      if (replaced.has(around)) continue
      replaced.add(around)
      const { from, to } = inside(around)
      const wrap = syntax.wrap(
        format,
        text.slice(from, to),
        { before: text[around.from - 1] ?? "", after: text[around.to] ?? "" },
        color,
      )
      if (!wrap) return undefined
      changes.push(
        { from: around.from, to: from, insert: wrap.open },
        { from: to, to: around.to, insert: wrap.close },
      )
      continue
    }
    if (VERBATIM.has(format)) {
      parts.push(
        ...subtract(run, same)
          .map((part) => trim(text, part))
          .filter(({ from, to }) => from < to),
      )
      continue
    }
    let whole = run
    for (let grown = true; grown; ) {
      grown = false
      for (const mark of same)
        if (mark.from <= whole.to && mark.to >= whole.from) {
          replaced.add(mark)
          if (contains(whole, mark)) continue
          whole = union(whole, mark)
          grown = true
        }
    }
    const last = parts.at(-1)
    if (last && last.to >= whole.from)
      parts[parts.length - 1] = union(last, whole)
    else parts.push(whole)
  }
  for (const mark of replaced)
    if (parts.some((part) => contains(part, mark)))
      changes.push(...unwrapped(mark))
  const done = parts.flatMap((part) => uncrossed(reading, part, format))
  for (const part of done) {
    const wrap = syntax.wrap(
      format,
      VERBATIM.has(format)
        ? text.slice(part.from, part.to)
        : markupOf(reading, part),
      { before: text[part.from - 1] ?? "", after: text[part.to] ?? "" },
      color,
    )
    if (!wrap) return undefined
    changes.push(
      { from: part.from, to: part.from, insert: wrap.open },
      ...(wrap.escapes ?? []).map((at) => ({
        from: part.from + at,
        to: part.from + at,
        insert: "\\",
      })),
      { from: part.to, to: part.to, insert: wrap.close },
    )
  }
  return { changes, done }
}

/** Whether each of `runs` has the format, or has none of it, after `changes`. */
function comesOut(
  reading: Reading,
  changes: readonly Change[],
  runs: readonly Range[],
  of: (mark: Mark) => boolean,
  on: boolean,
): boolean {
  const { reread } = reading.syntax
  if (!reread) return true
  const after = reread(changed(reading.text, changes))
  return runs.every((run) => {
    const now = {
      from: moved(run.from, changes, 1),
      to: moved(run.to, changes, -1),
    }
    return on
      ? givenBy(after, now, of) !== undefined
      : !after.marks.some((mark) => of(mark) && overlaps(mark, now))
  })
}

/** An edit of the text; `cursor` is there when the selection is not kept. */
export type Edit = { changes: Change[]; cursor?: number }

/** Where the cursor can write marks: not in code, nor before a list's text. */
export function placeFor(reading: Reading, at: number): number | undefined {
  const within = ({ from, to }: Range) => from < at && to > at
  if (at < reading.start) return undefined
  // Empty marks can look like something else, as `****` like a line.
  if (FORMATS.some((one) => reading.syntax.emptyAt(reading.text, at, one)))
    return at
  if (
    reading.excluded.some(within) ||
    reading.atoms.some(
      (atom) =>
        within(atom) &&
        !atom.inner?.some(({ from, to }) => from <= at && to >= at),
    ) ||
    reading.marks.some(
      (mark) =>
        VERBATIM.has(mark.format) &&
        mark.from + mark.open <= at &&
        mark.to - mark.close >= at,
    )
  )
    return undefined
  const lineStart = reading.text.lastIndexOf("\n", at - 1) + 1
  const end = reading.text.indexOf("\n", at)
  const line = reading.text.slice(lineStart, end < 0 ? undefined : end)
  return Math.max(at, lineStart + reading.prefix(line))
}

function formatCursor(
  reading: Reading,
  at: number,
  format: Format,
  color: Color | undefined,
): Edit | undefined {
  const { text, syntax } = reading
  const mark = formatAt(reading, at, format)
  if (mark && sameAs(format, color)(mark)) return { changes: unwrapped(mark) }
  const range = mark ? inside(mark) : undefined
  const place = range ? at : placeFor(reading, at)
  if (place === undefined) return undefined
  const outer = mark ?? { from: place, to: place }
  const wrap = syntax.wrap(
    format,
    range ? text.slice(range.from, range.to) : "",
    { before: text[outer.from - 1] ?? "", after: text[outer.to] ?? "" },
    color,
  )
  if (!wrap) return undefined
  if (mark && range)
    return {
      changes: [
        { from: mark.from, to: range.from, insert: wrap.open },
        { from: range.to, to: mark.to, insert: wrap.close },
      ],
    }
  return {
    changes: [{ from: place, to: place, insert: wrap.open + wrap.close }],
    cursor: place + wrap.open.length,
  }
}

/**
 * Gives the selection a format, or takes it off when all of it has it.
 * Undefined when what is selected cannot have it.
 */
export function formatEdit(
  reading: Reading,
  selection: Range,
  format: Format,
  color?: Color,
): Edit | undefined {
  if (selection.from === selection.to)
    return formatCursor(reading, selection.from, format, color)
  const runs = runsOf(reading, selection).map((run) =>
    fitted(reading, run, format),
  )
  if (runs.length === 0) return undefined
  const of = sameAs(format, color)
  const given = runs.map((run) => givenBy(reading, run, of))
  if (given.every((marks) => marks !== undefined))
    return takenOff(reading, new Set(given.flat()), runs, of)
  const result = wrapped(reading, runs, format, color)
  if (!result || !comesOut(reading, result.changes, runs, of, true))
    return undefined
  return { changes: result.changes }
}

function takenOff(
  reading: Reading,
  marks: ReadonlySet<Mark>,
  runs: readonly Range[],
  of: (mark: Mark) => boolean,
): Edit | undefined {
  const all = [...marks]
  for (const keepRest of [true, false]) {
    // The runs of a mark over several lines are one, as they are in a row.
    const touched = runs.filter((run) => all.some((one) => overlaps(one, run)))
    const [first] = touched
    if (!first) return undefined
    const run = touched.reduce(union, first)
    const changes = removed(reading, all, run, keepRest)
    if (comesOut(reading, changes, runs, of, false)) return { changes }
  }
  return undefined
}

/** Takes every format off the selection, or off the text the cursor is in. */
export function clearEdit(
  reading: Reading,
  selection: Range,
): Edit | undefined {
  if (selection.from === selection.to) {
    const { from: at } = selection
    const marks = reading.marks.filter((mark) => {
      const { from, to } = inside(mark)
      return from <= at && to >= at
    })
    return { changes: marks.flatMap(unwrapped) }
  }
  const runs = runsOf(reading, selection)
  const marks = reading.marks.filter((mark) =>
    runs.some((run) => overlaps(mark, run)),
  )
  if (marks.length === 0) return { changes: [] }
  return takenOff(reading, new Set(marks), runs, () => true)
}

/** Whether the selection has `format`, and the colour of a highlight. */
export function formatOf(
  reading: Reading,
  selection: Range,
  format: Format,
): Pick<Mark, "color"> | undefined {
  if (selection.from === selection.to)
    return formatAt(reading, selection.from, format)
  const runs = runsOf(reading, selection).map((run) =>
    fitted(reading, run, format),
  )
  const given = runs.map((run) =>
    givenBy(reading, run, (mark) => mark.format === format),
  )
  if (runs.length === 0 || given.some((marks) => !marks)) return undefined
  const marks = given.flatMap((one) => one ?? [])
  const color = marks[0]?.color
  return {
    color: marks.every((mark) => mark.color === color) ? color : "other",
  }
}
