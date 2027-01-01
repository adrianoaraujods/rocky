import type { Construct } from "codemirror-obsidian-md/editor"
import { HIGHLIGHT_COLORS } from "remark-obsidian-md/syntax"

// `==highlights==` over several lines, which `remark-obsidian-md` 3.2.0 leaves
// as text. This reads only those: the library still reads the ones on a line.

type State = (code: number | null) => State | undefined
type Effects = {
  enter(type: string): void
  exit(type: string): void
  consume(code: number | null): void
}

const EQUALS = 61
const isLineEnding = (code: number | null) => code !== null && code < -2
/** A tab, a space, or an end of any kind. */
const isBlank = (code: number | null) =>
  code === null || code < 0 || code === 32

/** The part of a highlight on one line. */
const LINE = "rockyHighlightLine"

function tokenize(effects: Effects, ok: State, nok: State): State {
  let lines = 0
  let previous: number | null = null
  const consume = (code: number | null, next: State): State => {
    effects.consume(code)
    previous = code
    return next
  }
  const start: State = (code) => {
    effects.enter("obsidianHighlight")
    effects.enter(LINE)
    return consume(code, second)
  }
  const second: State = (code) =>
    code === EQUALS ? consume(code, first) : nok(code)
  // `a == b` is not the start of one.
  const first: State = (code) =>
    isBlank(code) || code === EQUALS ? nok(code) : inside(code)
  const inside: State = (code) => {
    if (code === null) return nok(code)
    if (isLineEnding(code)) {
      lines++
      effects.exit(LINE)
      return lineEnding(code)
    }
    if (code === EQUALS)
      return consume(code, isBlank(previous) ? opening : closing)
    return consume(code, inside)
  }
  // Another one starts here, so the first `==` started none.
  const opening: State = (code) =>
    code === EQUALS ? consume(code, opened) : inside(code)
  const opened: State = (code) =>
    isBlank(code) || code === EQUALS ? inside(code) : nok(code)
  const lineEnding: State = (code) => {
    effects.enter("lineEnding")
    const next = consume(code, lineStart)
    effects.exit("lineEnding")
    return next
  }
  const lineStart: State = (code) => {
    if (code === null) return nok(code)
    if (isLineEnding(code)) return lineEnding(code)
    effects.enter(LINE)
    return inside(code)
  }
  const closing: State = (code) => {
    if (code !== EQUALS) return inside(code)
    if (lines === 0) return nok(code)
    effects.consume(code)
    effects.exit(LINE)
    effects.exit("obsidianHighlight")
    return ok
  }
  return start
}

/** Highlights over several lines, for micromark. Goes after the library's own. */
export const longHighlights = {
  text: { [EQUALS]: { name: "rockyHighlight", tokenize } },
}

/** The text of a `==highlight==`, and the colour that an emoji first gives it. */
export function readHighlight(value: string): { color?: string; text: string } {
  const text = value.slice(2, -2)
  const emoji = String.fromCodePoint(text.codePointAt(0) ?? 0)
  const color = (HIGHLIGHT_COLORS as Record<string, string>)[emoji]
  return color ? { color, text: text.slice(emoji.length) } : { text }
}

/**
 * Where the inside of a highlight is in `text`. The library places it as if
 * its lines had nothing before them, but in a quote they have a `>`.
 */
export function placeInHighlight(
  text: string,
  highlight: Construct["node"],
): (point: { line: number; column: number; offset?: number }) => number {
  const start = highlight.position?.start
  const end = highlight.position?.end.offset ?? 0
  const value = "value" in highlight ? (highlight.value ?? "") : ""
  const lines = value.slice(0, -2).split("\n")
  const ends: number[] = []
  let from = start?.offset ?? 0
  for (let index = 1; index < lines.length; index++) {
    const at = text.indexOf("\n", from)
    ends.push(at)
    from = at + 1
  }
  ends.push(end - 2)
  return ({ line, column, offset = 0 }) => {
    const index = line - (start?.line ?? line)
    if (index <= 0) return offset
    const rest = (lines[index]?.length ?? 0) - (column - 1)
    return (ends[index] ?? end) - rest
  }
}
