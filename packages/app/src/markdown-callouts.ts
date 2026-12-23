import {
  EditorSelection,
  EditorState,
  type Extension,
  MapMode,
  Prec,
  type Range,
  StateEffect,
  StateField,
} from "@codemirror/state"
import {
  type Command,
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  WidgetType,
} from "@codemirror/view"
import {
  type Construct,
  type ConstructProvider,
  constructsField,
  isRevealed,
} from "codemirror-obsidian-md/editor"
import { resolveCalloutType } from "remark-obsidian-md/syntax"

import { boxProviders } from "./markdown-boxes.ts"

// Quotes and callouts (`> [!note]- Title`) in a Markdown note's live preview.
// Each is one box (markdown-boxes.ts). Its `>` marks and the callout's
// `[!type]` show on the lines the cursor is on, and a `+` or `-` after the type
// makes the callout fold. Folding changes what is shown, never the text.

const MARKER = /^>[ \t]?\[!([^\]\r\n]+)\]([+-]?)[ \t]*/

type Callout = {
  type: string
  icon: string
  color: string
  defaultTitle: string
  /** `+` starts open, `-` starts folded, and one without either never folds. */
  fold: string
  /** The callout's own `>`, and where its title starts and ends. */
  from: number
  titleFrom: number
  titleTo: number
  /** The end of its last line, with its line break's `\r`. */
  to: number
}

function lineEnd(state: EditorState, position: number): number {
  const line = state.doc.lineAt(position)
  return line.text.endsWith("\r") ? line.to - 1 : line.to
}

function readCallout(state: EditorState, construct: Construct): Callout | null {
  if (construct.type !== "blockquote") return null
  const { from } = construct
  const titleTo = lineEnd(state, from)
  const match = MARKER.exec(state.sliceDoc(from, titleTo))
  if (!match) return null
  const { type, definition, defaultTitle } = resolveCalloutType(
    match[1] ?? "",
    {},
  )
  return {
    type,
    icon: definition.icon ?? "pencil",
    color: definition.color ?? "",
    defaultTitle,
    fold: match[2] ?? "",
    from,
    titleFrom: from + match[0].length,
    titleTo,
    to: state.doc.lineAt(construct.to).to,
  }
}

// -- Folding -----------------------------------------------------------------

/** A callout folded or opened by hand, by the place and mark it had then. */
type Choice = { from: number; mark: string; folded: boolean }

type Folding = {
  callouts: readonly Callout[]
  choices: readonly Choice[]
  /** The callouts whose body is hidden, and what hides it. */
  folded: readonly Callout[]
  decorations: DecorationSet
}

const setFolded = StateEffect.define<Choice>()

function calloutsOf(state: EditorState): Callout[] {
  return state
    .field(constructsField)
    .flatMap((construct) =>
      construct.to < construct.from
        ? []
        : (readCallout(state, construct) ?? []),
    )
}

function fold(
  state: EditorState,
  callouts: readonly Callout[],
  choices: readonly Choice[],
): Folding {
  const opened: Choice[] = []
  const folded = callouts.filter(({ fold: mark, from, titleTo, to }) => {
    if (!mark || to <= titleTo) return false
    // Another mark in the text is a new choice.
    const chosen = choices.find((c) => c.from === from && c.mark === mark)
    if (!(chosen?.folded ?? mark === "-")) return false
    // Text the cursor gets into, from a search or by editing, is shown.
    const inside = state.selection.ranges.some(({ anchor, head }) =>
      [anchor, head].some((at) => at > titleTo && at < to),
    )
    if (inside) opened.push({ from, mark, folded: false })
    return !inside
  })
  return {
    callouts,
    choices: opened.reduce(choose, choices),
    folded,
    decorations: Decoration.set(
      folded.map(({ titleTo, to }) =>
        Decoration.replace({}).range(titleTo, to),
      ),
      true,
    ),
  }
}

function choose(choices: readonly Choice[], choice: Choice): Choice[] {
  return [...choices.filter(({ from }) => from !== choice.from), choice]
}

const foldingField = StateField.define<Folding>({
  create: (state) => fold(state, calloutsOf(state), []),
  update(value, transaction) {
    const { changes, docChanged, effects, startState, state } = transaction
    const chosen = effects.filter((effect) => effect.is(setFolded))
    const parsed =
      state.field(constructsField) !== startState.field(constructsField)
    if (!parsed && !transaction.selection && chosen.length === 0) return value
    let { choices } = value
    if (docChanged)
      choices = choices.flatMap((choice) => {
        const from = changes.mapPos(choice.from, 1, MapMode.TrackDel)
        return from === null ? [] : [{ ...choice, from }]
      })
    choices = chosen.reduce((all, { value: one }) => choose(all, one), choices)
    return fold(state, parsed ? calloutsOf(state) : value.callouts, choices)
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({ decorations }) => decorations),
    EditorView.atomicRanges.of(
      (view) => view.state.field(field, false)?.decorations ?? Decoration.none,
    ),
  ],
})

function foldingOf(state: EditorState): Folding | undefined {
  return state.field(foldingField, false)
}

function setCalloutFolded(view: EditorView, callout: Callout, folded: boolean) {
  const { selection } = view.state
  const { from, fold: mark, titleTo, to } = callout
  view.dispatch({
    effects: setFolded.of({ from, mark, folded }),
    // The cursor stays out of what is hidden. Setting the selection also has
    // the decorations drawn again.
    selection: EditorSelection.create(
      selection.ranges.map((range) =>
        folded && range.to > titleTo && range.from <= to
          ? EditorSelection.cursor(titleTo)
          : range,
      ),
      selection.mainIndex,
    ),
  })
}

/** Folds or opens the callout at the cursor: the innermost that can. */
function foldAtCursor(folded: boolean): Command {
  return (view) => {
    const { head } = view.state.selection.main
    const folding = foldingOf(view.state)
    const callout = folding?.callouts.findLast(
      (one) =>
        one.fold !== "" &&
        one.to > one.titleTo &&
        one.from <= head &&
        one.to >= head &&
        folding.folded.includes(one) !== folded,
    )
    if (!callout) return false
    setCalloutFolded(view, callout, folded)
    return true
  }
}

/** Right at the end of a folded title goes to the line after the callout. */
const passFolded: Command = (view) => {
  const { doc, selection } = view.state
  const { head, empty } = selection.main
  const callout = foldingOf(view.state)?.folded.find((c) => c.titleTo === head)
  if (!empty || !callout || callout.to >= doc.length) return false
  view.dispatch({
    selection: { anchor: callout.to + 1 },
    scrollIntoView: true,
    userEvent: "select",
  })
  return true
}

const keepFolded = EditorState.transactionFilter.of((transaction) => {
  const { changes, docChanged, startState } = transaction
  const folded = foldingOf(startState)?.folded
  if (!folded || folded.length === 0) return transaction
  if (docChanged) {
    // One press of a key does not delete text that is not seen: it shows it.
    if (!transaction.isUserEvent("delete") || !startState.selection.main.empty)
      return transaction
    const cut = folded.filter(({ titleTo, to }) =>
      changes.touchesRange(titleTo + 1, to - 1),
    )
    return cut.length === 0
      ? transaction
      : {
          effects: cut.map(({ from, fold: mark }) =>
            setFolded.of({ from, mark, folded: false }),
          ),
          selection: startState.selection,
        }
  }
  if (!transaction.selection || !transaction.isUserEvent("select"))
    return transaction
  // The end of a folded title's line is the end of the hidden text too.
  const { ranges, mainIndex } = transaction.selection
  const titleAt = (at: number) => folded.find(({ to }) => to === at)?.titleTo
  if (!ranges.some(({ empty, head }) => empty && titleAt(head) !== undefined))
    return transaction
  return [
    transaction,
    {
      selection: EditorSelection.create(
        ranges.map((range) =>
          range.empty
            ? EditorSelection.cursor(titleAt(range.head) ?? range.head)
            : range,
        ),
        mainIndex,
      ),
    },
  ]
})

const CHEVRON = "M4 6l4 4 4-4"

class FoldButton extends WidgetType {
  private readonly folded: boolean

  constructor(folded: boolean) {
    super()
    this.folded = folded
  }

  eq(other: FoldButton) {
    return this.folded === other.folded
  }

  private label(button: HTMLElement) {
    const label = this.folded ? "Open callout" : "Fold callout"
    button.setAttribute("aria-expanded", String(!this.folded))
    button.setAttribute("aria-label", label)
    button.title = label
  }

  toDOM(view: EditorView) {
    const button = view.dom.ownerDocument.createElement("button")
    button.type = "button"
    button.className = "rocky-callout-fold"
    button.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${CHEVRON}"/></svg>`
    this.label(button)
    // The text keeps the focus, and a phone its keyboard.
    button.addEventListener("mousedown", (event) => event.preventDefault())
    button.addEventListener("click", () => {
      const at = view.posAtDOM(button)
      const folding = foldingOf(view.state)
      // A quote in the title's place can end where it does.
      const callout = folding?.callouts.find(
        ({ from, titleTo }) => from <= at && titleTo >= at,
      )
      if (callout)
        setCalloutFolded(view, callout, !folding?.folded.includes(callout))
    })
    return button
  }

  // The same button turns, and keeps the focus.
  updateDOM(button: HTMLElement) {
    this.label(button)
    return true
  }

  ignoreEvent() {
    return true
  }
}

// -- Drawing -----------------------------------------------------------------

/** The callout's icon, and the name of its type when it has no title. */
class CalloutHead extends WidgetType {
  private readonly icon: string
  private readonly title: string

  constructor(icon: string, title: string) {
    super()
    this.icon = icon
    this.title = title
  }

  eq(other: CalloutHead) {
    return this.icon === other.icon && this.title === other.title
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const head = doc.createElement("span")
    head.className = "rocky-callout-head"
    const icon = doc.createElement("span")
    icon.className = "callout-title-icon"
    icon.dataset.icon = this.icon
    head.append(icon, this.title)
    return head
  }

  ignoreEvent() {
    return false
  }
}

const hidden = Decoration.replace({})
const rawMark = Decoration.mark({ class: "rocky-raw-mark" })
const titleLine = Decoration.line({ class: "callout-title" })

/** Where the quote's own `>` and its space are on each of its lines. */
function* quoteMarks(state: EditorState, { from, to }: Construct) {
  const { doc } = state
  const first = doc.lineAt(from)
  const outer = first.text.slice(0, from - first.from).split(">").length - 1
  const mark = new RegExp(`^((?:\\s*>\\s?){${outer}})\\s*>\\s?`)
  const last = doc.lineAt(to).number
  for (let number = first.number; number <= last; number++) {
    const line = number === first.number ? first : doc.line(number)
    if (line === first) {
      const length = /^>[ \t]?/.exec(line.text.slice(from - line.from))?.[0]
      if (length) yield { line, from, to: from + length.length }
      continue
    }
    const match = mark.exec(line.text)
    // A line may go on without the mark.
    if (match)
      yield {
        line,
        from: line.from + (match[1]?.length ?? 0),
        to: line.from + match[0].length,
      }
  }
}

export const quoteProvider: ConstructProvider = {
  name: "rocky-quotes",
  types: ["blockquote"],
  decorate(construct, { state, revealed }) {
    const out: Range<Decoration>[] = []
    const callout = readCallout(state, construct)
    const folding = foldingOf(state)
    const folded = folding?.folded.some(({ from }) => from === construct.from)
    for (const { line, from, to } of quoteMarks(state, construct)) {
      const raw = revealed && isRevealed(state, line.from, line.to)
      const title = callout && line.from <= callout.from
      if (!title) {
        if (folded) break
        if (to > from) out.push((raw ? rawMark : hidden).range(from, to))
        continue
      }
      out.push(titleLine.range(line.from))
      const { titleFrom, titleTo } = callout
      const name = titleFrom === titleTo ? callout.defaultTitle : ""
      out.push(
        (raw
          ? rawMark
          : Decoration.replace({ widget: new CalloutHead(callout.icon, name) })
        ).range(from, titleFrom),
      )
      if (callout.fold && callout.to > titleTo)
        out.push(
          Decoration.widget({
            widget: new FoldButton(folded === true),
            side: 1,
          }).range(titleTo),
        )
    }
    return out
  },
}

export const markdownQuotes: Extension = [
  foldingField,
  keepFolded,
  Prec.high(
    keymap.of([
      { key: "ArrowRight", run: passFolded },
      { key: "Ctrl-Shift-[", mac: "Cmd-Alt-[", run: foldAtCursor(true) },
      { key: "Ctrl-Shift-]", mac: "Cmd-Alt-]", run: foldAtCursor(false) },
    ]),
  ),
  boxProviders.of((construct, state) => {
    if (construct.type !== "blockquote") return null
    const callout = readCallout(state, construct)
    if (!callout)
      return { tagName: "div", attributes: { class: "rocky-quote" } }
    const attributes: Record<string, string> = {
      class: "callout",
      "data-callout": callout.type,
    }
    if (callout.color) attributes.style = `--callout-color: ${callout.color}`
    return { tagName: "div", attributes }
  }),
]
