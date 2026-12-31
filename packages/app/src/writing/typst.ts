import type { Highlight } from "@rocky/engine"

import {
  type Atom,
  COLORS,
  type Color,
  type Format,
  type Mark,
  type Range,
  type Reading,
  subtract,
  type Syntax,
  type Wrap,
} from "./marks.ts"

/** The names of maths that need nothing more to be a formula. */
export const MATHS_NAMES = new Set(
  `alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi
  omicron pi rho sigma tau upsilon phi chi psi omega Alpha Beta Gamma Delta
  Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Tau
  Upsilon Phi Chi Psi Omega sum product integral infinity oo dot dots times div
  plus minus eq lt gt in subset union inter forall exists partial nabla arrow
  approx prop sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan log ln
  lg exp lim max min sup inf det gcd dim ker deg mod NN ZZ QQ RR CC`.split(
    /\s+/,
  ),
)

/** A word to Typst, but for the scripts that are written without spaces. */
const WORDY =
  /^(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}]$/u
const inWord = (before = "", after = "") =>
  WORDY.test(before) && WORDY.test(after)

/** What would go on with the code of a call that ends in `]`. */
const GOES_ON = /^[([;.]$/

/** `#name(…)[` and `]`, the call ended if what follows would go on with it. */
export function callAround(call: string, after: string): Wrap {
  return { open: `#${call}[`, close: GOES_ON.test(after) ? "];" : "]" }
}

/** Whether every bracket in `text` has its other one, as Typst wants. */
export function isBalanced(text: string): boolean {
  let depth = 0
  for (const [sign] of text.matchAll(/\\[^]|[[\]]/g)) {
    if (sign === "[") depth++
    else if (sign === "]" && --depth < 0) return false
  }
  return depth === 0
}

const SIGNS = { bold: "*", italic: "_" }
const CALLS = {
  bold: "strong",
  italic: "emph",
  strikethrough: "strike",
  highlight: "highlight",
}

/** See through, so that it suits a light page and a dark one. */
const callOf = (format: keyof typeof CALLS, color?: Color) =>
  CALLS[format] + (color ? `(fill: ${color}.transparentize(60%))` : "")

/** Whether `text` is a formula that compiles; else it is a text in one. */
function isFormula(text: string): boolean {
  if (/["#$\\]|\/[/*]|^\s*[_^/]|[_^/]\s*(?:[_^/)\]}&,;]|$)/.test(text))
    return false
  const words = text.match(/\p{L}[\p{L}\p{N}]+/gu) ?? []
  return words.every((word) => MATHS_NAMES.has(word))
}

/** What to write around `text` to have it in a formula. */
export function mathsAround(text: string): Wrap {
  if (!text || isFormula(text)) return { open: "$", close: "$" }
  return {
    open: '$"',
    close: '"$',
    escapes: [...text.matchAll(/["\\]/g)].map(({ index }) => index),
  }
}

function codeAround(text: string): Wrap {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map(([run]) => run.length),
  )
  if (longest === 0) return { open: "`", close: "`" }
  // The word right after three or more is the code's language.
  const fence = "`".repeat(Math.max(3, longest + 1))
  return { open: `${fence} `, close: ` ${fence}` }
}

const syntax: Syntax = {
  wrap(format, text, { before, after }, color) {
    switch (format) {
      case "code":
        return codeAround(text)
      case "math":
        return mathsAround(text)
      case "comment":
        return /\/\*|\*\//.test(text)
          ? undefined
          : { open: "/* ", close: " */" }
      case "bold":
      case "italic": {
        if (!isBalanced(text)) return undefined
        const sign = SIGNS[format]
        // Beside letters the sign is one too, and an address would go on
        // with it.
        const isText =
          inWord(before, text ? text[0] : "a") ||
          inWord(text ? text.at(-1) : "a", after) ||
          /https?:\/\/\S*$/.test(text)
        return isText
          ? callAround(callOf(format), after)
          : { open: sign, close: sign }
      }
      default:
        return isBalanced(text)
          ? callAround(callOf(format, color), after)
          : undefined
    }
  },
  emptyAt(text, at, format) {
    const colors = format === "highlight" ? [undefined, ...COLORS] : [undefined]
    const wraps =
      format === "code"
        ? [codeAround("")]
        : format === "math"
          ? [mathsAround("")]
          : format === "comment"
            ? [{ open: "/* ", close: " */" }]
            : colors.map((color) => callAround(callOf(format, color), ""))
    if (format === "bold" || format === "italic")
      wraps.push({ open: SIGNS[format], close: SIGNS[format] })
    for (const [index, { open, close }] of wraps.entries()) {
      if (at < open.length || !text.startsWith(open, at - open.length)) continue
      if (!text.startsWith(close, at)) continue
      const ended = close === "]" && text[at + 1] === ";" ? 1 : 0
      return {
        format,
        from: at - open.length,
        to: at + close.length + ended,
        open: open.length,
        close: close.length + ended,
        color: colors[index],
      }
    }
    return undefined
  },
  parts(text, { format, to, from }, at) {
    if (text[from] === "#") return !GOES_ON.test(text[to] ?? "")
    return (
      (format !== "bold" && format !== "italic") ||
      !inWord(text[at - 1], text[at])
    )
  },
}

const CALL = /^#(strong|emph|strike|highlight)(\((?:[^()]|\([^()]*\))*\))?\[/
const FORMAT_OF: Record<string, Format> = {
  strong: "bold",
  emph: "italic",
  strike: "strikethrough",
  highlight: "highlight",
}

/** Code that is there for what it does, and shows nothing itself. */
const STATEMENT = /^#(?:let|set|show|import|include|if|for|while|context)\b/

/** The mark that a call with one text, `blocks`, is. */
function callMark(
  source: string,
  range: Range,
  blocks: readonly Range[],
): Mark | undefined {
  const [, name = "", args = ""] = CALL.exec(source) ?? []
  const format = FORMAT_OF[name]
  const [inner, ...others] = blocks
  if (!format || !inner || others.length > 0) return undefined
  const open = inner.from - range.from
  if (open !== name.length + args.length + 2) return undefined
  const mark = { ...range, format, open, close: range.to - inner.to }
  if (format !== "highlight") return args ? undefined : mark
  if (!args) return mark
  const fill = /\bfill:\s*([a-z]+)\b/.exec(args)?.[1]
  return { ...mark, color: COLORS.find((one) => one === fill) ?? "other" }
}

const PREFIX = /^[ \t]*(?:(?:(?:[-+]|\d+\.|=+)(?:[ \t]+|$))|\/[ \t]+)*/

/** A quote that is a paragraph of its own. */
const QUOTE = /^#quote\([^()]*\bblock:\s*true\b[^()]*\)\[/

/** Where the code that starts at `from` ends, in the content of other code. */
function codeEnd(
  text: string,
  from: number,
  closes: ReadonlyMap<number, number>,
): number {
  const isStatement = STATEMENT.test(text.slice(from, from + 10))
  let at = from + 1
  while (at < text.length) {
    const close = closes.get(at)
    const sign = text[at] ?? ""
    if (close !== undefined) at = close
    else if (sign === ";") return at + 1
    else if (sign === "\n" || sign === "]") break
    else if (
      isStatement ||
      /[\p{L}\p{N}_-]/u.test(sign) ||
      (sign === "." && /\p{L}/u.test(text[at + 1] ?? ""))
    )
      at++
    else break
  }
  return at
}

/**
 * Reads where a Typst note has its formats, from what the engine says of its
 * syntax. `start` is where its text starts, after its properties.
 */
export function readTypst(
  text: string,
  highlights: readonly Highlight[],
  start = 0,
): Reading {
  const marks: Mark[] = []
  const atoms: Atom[] = []
  const excluded: Range[] = []
  const quotes: { whole: Range; inner: Range }[] = []
  const codes: Range[] = []
  /** Where code may start in the content of other code, which has no tag. */
  const hashes: number[] = []
  /** What is between the brackets of each content block. */
  const blocks: Range[] = []
  /** Where each bracket and parenthesis is closed. */
  const closes = new Map<number, number>()
  const open: number[] = []
  for (const { from, to, tag } of highlights.toSorted(
    (a, b) => a.from - b.from,
  )) {
    if (from < start && !tag.includes("typ-code")) continue
    const source = text.slice(from, to)
    const range = { from, to }
    const mark = (format: Format, before: number, after = before) =>
      marks.push({ ...range, format, open: before, close: after })
    const [kind] = tag.split(" ")
    if (source === "#") hashes.push(from)
    switch (kind) {
      case "typ-strong":
      case "typ-emph": {
        const sign = kind === "typ-strong" ? "*" : "_"
        if (to - from > 1 && source.startsWith(sign) && source.endsWith(sign))
          mark(kind === "typ-strong" ? "bold" : "italic", 1)
        break
      }
      case "typ-raw": {
        const fence = /^`+/.exec(source)?.[0].length ?? 0
        if (source.includes("\n")) excluded.push(range)
        else if (fence < 3) mark("code", 1)
        else if (/^`+ [^]+ `+$/.test(source)) mark("code", fence + 1)
        else atoms.push(range)
        break
      }
      case "typ-equation":
        if (/^\$\s[^]*\s\$$/.test(source)) {
          const line = text.lastIndexOf("\n", from - 1) + 1
          const alone =
            !text.slice(from === 0 ? 0 : line, from).trim() &&
            /^[ \t]*(?:\n|$)/.test(text.slice(to))
          if (alone || source.includes("\n")) excluded.push(range)
          else atoms.push(range)
        } else if (/^\$"(?:[^"\\]|\\.)*"\$$/.test(source))
          marks.push({
            ...range,
            format: "math",
            open: 2,
            close: 2,
            escapes: [...source.matchAll(/\\./g)].map(
              ({ index }) => from + index,
            ),
          })
        else if (to - from > 1) mark("math", 1)
        break
      case "typ-comment":
        if (source.startsWith("//") || !source.endsWith("*/"))
          excluded.push(range)
        else mark("comment", /^\/\* [^]* \*\/$/.test(source) ? 3 : 2)
        break
      case "typ-code":
        codes.push(range)
        break
      case "typ-punct":
        if (source === "[" || source === "(") open.push(from)
        else if (source === "]" || source === ")") {
          const before = open.pop()
          if (before === undefined) break
          closes.set(before, to)
          if (source === "]") blocks.push({ from: before + 1, to: from })
        }
        break
      case "typ-escape":
      case "typ-label":
      case "typ-ref":
        atoms.push(range)
        break
      case "typ-link":
        if (/^https?:/.test(source)) atoms.push(range)
        break
    }
  }
  for (const from of hashes)
    if (
      blocks.some((block) => block.from <= from && block.to > from) &&
      !codes.some((code) => code.from === from)
    )
      codes.push({ from, to: codeEnd(text, from, closes) })
  for (const code of codes) {
    const within = blocks.filter(
      ({ from, to }) => from > code.from && to < code.to,
    )
    const inner = within.filter(
      (block) =>
        !within.some(
          (other) =>
            other !== block && other.from <= block.from && other.to >= block.to,
        ),
    )
    const source = text.slice(code.from, code.to)
    const mark = callMark(source, code, inner)
    const [only] = inner
    if (mark) marks.push(mark)
    else if (only && inner.length === 1 && QUOTE.test(source)) {
      quotes.push({ whole: code, inner: only })
      excluded.push(...subtract(code, inner))
    } else if (STATEMENT.test(source) || source.includes("\n"))
      excluded.push(...subtract(code, inner))
    else atoms.push({ ...code, inner })
  }
  return {
    text,
    marks,
    atoms,
    // The term of a term list ends at its colon.
    excluded: [
      ...excluded,
      ...[...text.matchAll(/^[ \t]*\/[ \t][^:\n]*(:)/gm)].map(
        ({ 0: term, index }) => ({
          from: index + term.length - 1,
          to: index + term.length,
        }),
      ),
    ],
    fixed: excluded.filter(
      ({ from }) =>
        !quotes.some(({ whole }) => from >= whole.from && from < whole.to) ||
        quotes.some(({ inner }) => from >= inner.from && from < inner.to),
    ),
    quotes,
    start,
    prefix: (line) => PREFIX.exec(line)?.[0].length ?? 0,
    trimmed: (line) => {
      const end = line.replace(/(?:\s*<[\p{L}\p{N}_:.-]+>)?\s*$/u, "").length
      const slashes = /\\*$/.exec(line.slice(0, end))?.[0].length ?? 0
      return end - (slashes % 2)
    },
    syntax,
  }
}
