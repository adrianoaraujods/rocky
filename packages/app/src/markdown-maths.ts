import {
  type Command,
  Decoration,
  EditorView,
  keymap,
  WidgetType,
} from "@codemirror/view"
import {
  type ConstructProvider,
  constructsField,
} from "codemirror-obsidian-md/editor"
import { render as renderMath } from "katex"
import { htmlFlow } from "micromark-core-commonmark"
import type { Data } from "unified"

import { LATEX_LIMITS } from "./latex-limits.ts"
import { isDiagram } from "./markdown-diagrams.ts"

// Maths in a Markdown note. Obsidian takes `$$…$$` as display maths wherever
// the two are; remark-math wants each alone on its line, and without the
// second takes the whole rest of the note. It also takes `$5 and $6` as maths.

type Syntax = NonNullable<Data["micromarkExtensions"]>[number]
type Constructs = Exclude<
  NonNullable<Syntax["flow"]>[string],
  readonly unknown[] | undefined
>
type Tokenizer = Constructs["tokenize"]
type State = ReturnType<Tokenizer>
type Code = Parameters<State>[0]

type Token = Parameters<Parameters<Tokenizer>[0]["enter"]>[0]

/** The tokens of `mdast-util-math`, which makes the nodes. */
const FLOW = "mathFlow" as Token
const FENCE = "mathFlowFence" as Token
const SEQUENCE = "mathFlowFenceSequence" as Token
const VALUE = "mathFlowValue" as Token

/** The same, for maths in a line. */
const TEXT = "mathText" as Token
const TEXT_SEQUENCE = "mathTextSequence" as Token
const TEXT_DATA = "mathTextData" as Token

const DOLLAR = 36
const LESS_THAN = 60
const BACKSLASH = 92
const isLineEnd = (code: Code) => code !== null && code < -2
const isBlank = (code: Code) => code === null || code < 0 || code === 32
const isDigit = (code: Code) => code !== null && code >= 48 && code <= 57

/** Blocks that no formula has. */
const NOTE_BLOCK =
  /^\s*(?:#{1,6}\s|>|(?:`{3}|~{3})[\w-]*\s*$|!?\[\[|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s|\p{L}{2})|\|[\s:]*-{2}|(?:-{3,}|\*{3,})\s*$)/u
const TWO_WORDS = /\p{L}{4}|\p{L}{2,}[\s,]+\p{L}{2,}/u
const THREE_WORDS = /\p{L}{2,}[\s,]+\p{L}{2,}[\s,]+\p{L}{2,}/u

/** Whether a line is the note's own text, not a formula's. */
export function isNoteText(line: string): boolean {
  if (/[\\{}]/.test(line)) return false
  return (
    NOTE_BLOCK.test(line) ||
    THREE_WORDS.test(line) ||
    (!/[\^_=&]/.test(line) && TWO_WORDS.test(line))
  )
}

/**
 * Where the `$$` that closes the one at `at` starts, when it has one. Blank
 * lines can only be in a formula whose `$$` is alone on its line, and only
 * while what follows them could be one: a `$$` just typed would otherwise pair
 * with the next formula's, and take all the text between them.
 */
function closingOf(text: string, at: number): number | undefined {
  const size = /^\$+/.exec(text.slice(at))?.[0].length ?? 0
  if (size < 2) return undefined
  const lineStart = text.lastIndexOf("\n", at - 1) + 1
  const quotes = text.slice(lineStart, at).split(">").length - 1
  const quoted = new RegExp(`^(?:[ \\t]*>){${quotes}}`)
  let from = at + size
  let end = text.indexOf("\n", from)
  const alone = !text.slice(from, end < 0 ? undefined : end).trim()
  let blank = false
  for (let first = true; ; first = false) {
    if (end < 0) end = text.length
    let line = text.slice(from, end)
    if (!first) {
      const prefix = quoted.exec(line)?.[0].length
      if (prefix === undefined) return undefined
      from += prefix
      line = line.slice(prefix)
      if (!line.trim()) {
        if (!alone) return undefined
        blank = true
      } else if (blank && isNoteText(line)) return undefined
    }
    for (const { 0: found, index } of line.matchAll(/\\.|\$+/g)) {
      if (found.startsWith("\\") || found.length < size) continue
      return line.slice(index + found.length).trim() ? undefined : from + index
    }
    if (end === text.length) return undefined
    from = end + 1
    end = text.indexOf("\n", from)
  }
}

type Parser = ThisParameterType<Tokenizer>["parser"]

/**
 * The text being parsed: a tokenizer cannot look ahead over several lines. The
 * library parses the inside of a highlight or a footnote on its own meanwhile,
 * so the parser that reads the whole text is remembered too.
 */
let source = ""
let reader: Parser | undefined

/** Says which text the parser with `obsidianMaths` is about to read. */
export function readingMathsOf(text: string) {
  // The parser does not count the mark.
  source = text.startsWith("\uFEFF") ? text.slice(1) : text
  reader = undefined
}

/** Matches nothing. It is tried on every line, so it sees each parser first. */
const noteReader: Constructs = {
  tokenize(_effects, _ok, nok) {
    reader ??= this.parser
    return nok
  },
}

const lineBreak: Constructs = {
  partial: true,
  tokenize(effects, ok, nok) {
    return (code) => {
      effects.enter("lineEnding")
      effects.consume(code)
      effects.exit("lineEnding")
      return (next) =>
        next === null || this.parser.lazy[this.now().line]
          ? nok(next)
          : ok(next)
    }
  },
}

const displayMathsFlow: Constructs = {
  name: "displayMaths",
  // Lines like `- x` stay in the formula.
  concrete: true,
  tokenize(effects, ok, nok) {
    const tail = this.events.at(-1)
    const indent =
      tail?.[1].type === "linePrefix"
        ? tail[2].sliceSerialize(tail[1], true).length
        : 0
    let closing = 0
    // A tab is several codes at one place.
    const closes = (code: Code) =>
      code === DOLLAR && this.now().offset === closing

    const start: State = (code) => {
      const found =
        this.parser === reader
          ? closingOf(source, this.now().offset)
          : undefined
      if (found === undefined) return nok(code)
      closing = found
      effects.enter(FLOW)
      effects.enter(FENCE)
      effects.enter(SEQUENCE)
      return opening(code)
    }
    const opening: State = (code) => {
      if (code === DOLLAR) {
        effects.consume(code)
        return opening
      }
      effects.exit(SEQUENCE)
      effects.exit(FENCE)
      return this.interrupt ? ok(code) : content(code)
    }
    const content: State = (code) => {
      if (closes(code)) return closingFence(code)
      // Its quote or list ended first.
      if (code === null) return nok(code)
      if (isLineEnd(code))
        return effects.attempt(lineBreak, lineStart(indent), nok)(code)
      effects.enter(VALUE)
      return value(code)
    }
    const value: State = (code) => {
      if (code === null || isLineEnd(code) || closes(code)) {
        effects.exit(VALUE)
        return content(code)
      }
      effects.consume(code)
      return value
    }
    /** Leaves out as much indentation as the opening `$$` has. */
    const lineStart =
      (left: number): State =>
      (code) => {
        if (left === 0 || (code !== -2 && code !== -1 && code !== 32))
          return content(code)
        effects.enter("linePrefix")
        effects.consume(code)
        effects.exit("linePrefix")
        return lineStart(left - 1)
      }
    const closingFence: State = (code) => {
      effects.enter(FENCE)
      effects.enter(SEQUENCE)
      return closingSequence(code)
    }
    const closingSequence: State = (code) => {
      if (code === DOLLAR) {
        effects.consume(code)
        return closingSequence
      }
      effects.exit(SEQUENCE)
      return trailing(code)
    }
    const trailing: State = (code) => {
      if (code !== null && !isLineEnd(code)) {
        effects.enter("whitespace")
        effects.consume(code)
        effects.exit("whitespace")
        return trailing
      }
      effects.exit(FENCE)
      effects.exit(FLOW)
      return ok(code)
    }
    return start
  },
}

/**
 * `$x$` in a line, as Pandoc and Obsidian read it, so that prices are text: no
 * space right inside either `$`, and no digit right after the second.
 */
const inlineMaths: Constructs = {
  name: "inlineMaths",
  previous(code) {
    return code !== DOLLAR || this.events.at(-1)?.[1].type === "characterEscape"
  },
  tokenize(effects, ok, nok) {
    let last: Code = null
    let closing = 0
    const start: State = (code) => {
      effects.enter(TEXT)
      effects.enter(TEXT_SEQUENCE)
      effects.consume(code)
      effects.exit(TEXT_SEQUENCE)
      return first
    }
    const first: State = (code) =>
      code === DOLLAR || isBlank(code) ? nok(code) : between(code)
    const between: State = (code) => {
      if (code === null) return nok(code)
      if (isLineEnd(code)) {
        effects.enter("lineEnding")
        effects.consume(code)
        effects.exit("lineEnding")
        last = code
        return between
      }
      if (code === DOLLAR) {
        closing = 0
        const token = effects.enter(TEXT_SEQUENCE)
        const sequence: State = (next) => {
          if (next === DOLLAR) {
            effects.consume(next)
            closing++
            return sequence
          }
          if (closing > 1) {
            token.type = TEXT_DATA
            last = DOLLAR
            return data(next)
          }
          if (isBlank(last) || isDigit(next)) return nok(next)
          effects.exit(TEXT_SEQUENCE)
          effects.exit(TEXT)
          return ok(next)
        }
        return sequence(code)
      }
      effects.enter(TEXT_DATA)
      return data(code)
    }
    const data: State = (code) => {
      if (code === null || code === DOLLAR || isLineEnd(code)) {
        effects.exit(TEXT_DATA)
        return between(code)
      }
      effects.consume(code)
      last = code
      return code === BACKSLASH ? escaped : data
    }
    const escaped: State = (code) => {
      if (code !== DOLLAR && code !== BACKSLASH) return data(code)
      effects.consume(code)
      last = code
      return data
    }
    return start
  },
}

/** Whether the next line starts display maths. Tried at a line's end. */
const mathsNext: Constructs = {
  partial: true,
  tokenize(effects, ok, nok) {
    let indent = 0
    const lineStart: State = (code) => {
      if (code === null || this.parser.lazy[this.now().line]) return nok(code)
      return indented(code)
    }
    const indented: State = (code) => {
      if (code === -2 || code === -1 || code === 32) {
        // As much as makes a line code.
        if (++indent > 3) return nok(code)
        effects.enter("linePrefix")
        effects.consume(code)
        effects.exit("linePrefix")
        return indented
      }
      return code === DOLLAR &&
        this.parser === reader &&
        closingOf(source, this.now().offset) !== undefined
        ? ok(code)
        : nok(code)
    }
    return (code) => {
      if (code === null) return nok(code)
      effects.enter("lineEnding")
      effects.consume(code)
      effects.exit("lineEnding")
      return lineStart
    }
  },
}

/**
 * HTML as CommonMark reads it, except that a block that goes on until a blank
 * line also ends where display maths starts, as a paragraph does.
 */
const htmlBeforeMaths: Constructs = {
  ...htmlFlow,
  name: "htmlBeforeMaths",
  tokenize(effects, ok, nok) {
    // Of its checks at a line's end, the one for a blank line comes first, and
    // only in such a block. The other one fails only before a lazy line, which
    // `mathsNext` does not take.
    const check: typeof effects.check = (construct, yes, no) =>
      effects.check(construct, yes, effects.check(mathsNext, yes, no))
    return htmlFlow.tokenize.call(this, { ...effects, check }, ok, nok)
  },
}

/**
 * Maths as Obsidian reads it, in place of `remark-math`'s, which is left with
 * the `$$` in the middle of a line.
 */
export const obsidianMaths: Syntax = {
  disable: { null: ["mathFlow", "htmlFlow"] },
  document: { null: noteReader },
  flow: { [DOLLAR]: displayMathsFlow, [LESS_THAN]: htmlBeforeMaths },
  text: { [DOLLAR]: inlineMaths },
}

export class MathWidget extends WidgetType {
  readonly value: string
  readonly display: boolean

  constructor(value: string, display: boolean) {
    super()
    this.value = value
    this.display = display
  }

  eq(other: MathWidget) {
    return this.value === other.value && this.display === other.display
  }

  toDOM(view: EditorView) {
    const element = view.dom.ownerDocument.createElement("span")
    if (this.display) element.className = "rocky-display-math"
    renderMath(this.value, element, {
      ...LATEX_LIMITS,
      displayMode: this.display,
      throwOnError: false,
    })
    return element
  }

  ignoreEvent() {
    return false
  }
}

export const mathsProvider: ConstructProvider = {
  name: "rocky-maths",
  types: ["math", "inlineMath"],
  decorate({ from, to, node }, { state, revealed }) {
    if (revealed || (node.type !== "math" && node.type !== "inlineMath")) return
    // In the middle of a line `$$` is display maths too. It stays in its line:
    // a block of its own would be outside the callout, and passed over by the
    // arrow keys.
    const display = state.sliceDoc(from, from + 2) === "$$"
    return Decoration.replace({
      widget: new MathWidget(node.value, display),
    }).range(from, to)
  },
}

/** Whether `position` is folded away, in a callout. */
function isHidden(view: EditorView, position: number): boolean {
  return view.state.facet(EditorView.atomicRanges).some((ranges) => {
    let hidden = false
    ranges(view).between(position, position, () => {
      hidden = true
    })
    return hidden
  })
}

/** Goes into a formula or a diagram that moving by lines would pass over. */
const enterMaths =
  (forward: boolean): Command =>
  (view) => {
    const { state } = view
    const { main, ranges } = state.selection
    if (!main.empty || ranges.length > 1) return false
    const { head } = view.moveVertically(main, forward)
    const [above, below] = forward ? [main.head, head] : [head, main.head]
    const passed = state
      .field(constructsField)
      .filter(
        ({ type, node, from, to }) =>
          (type === "math" || isDiagram(node)) &&
          from > above &&
          to < below &&
          !isHidden(view, from),
      )
    const next = forward ? passed[0]?.from : passed.at(-1)?.to
    if (next === undefined) return false
    view.dispatch({
      selection: { anchor: next },
      scrollIntoView: true,
      userEvent: "select",
    })
    return true
  }

export const mathsKeys = keymap.of([
  { key: "ArrowDown", run: enterMaths(true) },
  { key: "ArrowUp", run: enterMaths(false) },
])
