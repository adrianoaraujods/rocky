import { Decoration, type EditorView, WidgetType } from "@codemirror/view"
import {
  type ConstructProvider,
  isRevealed,
} from "codemirror-obsidian-md/editor"

import { type Footnote, footnoteOf } from "./markdown-parse.ts"

// Footnotes in a Markdown note's live preview: `[^1]` and `^[text]` are a
// number, and pressing it shows what the footnote says.

/**
 * Draws Markdown in `parent`, with the definitions it may name, and returns
 * what lets go of it.
 */
export type DrawMarkdown = (
  parent: HTMLElement,
  source: string,
  definitions: string,
) => () => void

/** Shows a footnote's text beside its number until something else is done. */
function showFootnote(
  view: EditorView,
  button: HTMLElement,
  label: string,
  source: string,
  definitions: string,
  draw: DrawMarkdown,
  focus: boolean,
): { box: HTMLElement; close: () => void } {
  const doc = view.dom.ownerDocument
  const box = doc.createElement("div")
  box.className = "rocky-footnote-text"
  box.popover = "auto"
  box.tabIndex = -1
  box.setAttribute("role", "dialog")
  box.setAttribute("aria-label", label)
  view.dom.append(box)
  const release = draw(box, source, definitions)
  const place = () => {
    const at = button.getBoundingClientRect()
    const { width, height } = box.getBoundingClientRect()
    const { clientWidth, clientHeight } = doc.documentElement
    const margin = 8
    const left = Math.min(at.left, clientWidth - width - margin)
    // The number is raised: clear of the rest of its line.
    const below = at.bottom + 10
    const above = at.top - height - 4
    const top = below + height > clientHeight && above > margin ? above : below
    box.style.left = `${Math.max(margin, left)}px`
    box.style.top = `${top}px`
  }
  // An image or an embed in it changes its size.
  const sizes = new ResizeObserver(place)
  sizes.observe(box)
  const hide = () => box.hidePopover()
  const onScroll = (event: Event) => {
    if (!(event.target instanceof Node && box.contains(event.target))) hide()
  }
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true })
  // Following a link leaves the note.
  box.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a")) hide()
  })
  let open = true
  // Also when its number goes, with the note or without: that has no event.
  const close = () => {
    if (!open) return
    open = false
    doc.removeEventListener("scroll", onScroll, { capture: true })
    sizes.disconnect()
    release()
    box.remove()
  }
  box.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState === "closed") close()
  })
  box.showPopover()
  place()
  if (focus) box.focus({ preventScroll: true })
  return { box, close }
}

export class FootnoteNumber extends WidgetType {
  /** What closes the text of a number, by the number's element. */
  private static readonly shown = new WeakMap<Element, () => void>()
  private readonly number: number
  private readonly source: string
  private readonly definitions: string
  private readonly draw: DrawMarkdown

  private constructor(
    number: number,
    source: string,
    definitions: string,
    draw: DrawMarkdown,
  ) {
    super()
    this.number = number
    this.source = source
    this.definitions = definitions
    this.draw = draw
  }

  /** None for a footnote that nothing defines, which is only text. */
  static of(footnote: Footnote | undefined, draw: DrawMarkdown) {
    if (footnote?.source === undefined) return undefined
    const { number, source, definitions } = footnote
    return new FootnoteNumber(number, source, definitions, draw)
  }

  eq(other: FootnoteNumber) {
    return (
      this.definitions === other.definitions &&
      this.number === other.number &&
      this.source === other.source &&
      this.draw === other.draw
    )
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const raised = doc.createElement("sup")
    raised.className = "rocky-footnote-number"
    const button = doc.createElement("button")
    button.type = "button"
    button.textContent = String(this.number)
    const label = `Footnote ${this.number}`
    button.setAttribute("aria-label", label)
    button.setAttribute("aria-haspopup", "dialog")
    let shown: HTMLElement | undefined
    let closing = false
    button.addEventListener("mousedown", (event) => {
      // The text keeps the focus, and a phone its keyboard.
      event.preventDefault()
    })
    // A press outside the text closes it, and so does one on its number.
    button.addEventListener("pointerdown", () => {
      closing = shown?.isConnected === true
    })
    button.addEventListener("click", (event) => {
      const byKey = event.detail === 0
      if (closing && !byKey) closing = false
      else {
        const { box, close } = showFootnote(
          view,
          button,
          label,
          this.source,
          this.definitions,
          this.draw,
          byKey,
        )
        shown = box
        FootnoteNumber.shown.set(raised, close)
      }
    })
    raised.append(button)
    return raised
  }

  /** Closes the text of every number inside `dom`. */
  static release(dom: HTMLElement) {
    for (const number of dom.querySelectorAll(".rocky-footnote-number"))
      FootnoteNumber.shown.get(number)?.()
  }

  destroy(dom: HTMLElement) {
    FootnoteNumber.shown.get(dom)?.()
  }

  ignoreEvent() {
    return true
  }
}

/** The number a definition is under, in the place of its `[^name]:`. */
class DefinitionNumber extends WidgetType {
  private readonly number: number

  constructor(number: number) {
    super()
    this.number = number
  }

  eq(other: DefinitionNumber) {
    return this.number === other.number
  }

  toDOM(view: EditorView) {
    const label = view.dom.ownerDocument.createElement("span")
    label.className = "rocky-footnote-label"
    label.textContent = `${this.number}. `
    return label
  }

  ignoreEvent() {
    return false
  }
}

const rawMark = Decoration.mark({ class: "rocky-raw-mark" })
const definitionLine = Decoration.line({ class: "rocky-footnote-definition" })

export function footnoteProvider(draw: DrawMarkdown): ConstructProvider {
  return {
    name: "rocky-footnotes",
    types: ["obsidianFootnote", "footnoteReference", "footnoteDefinition"],
    decorate({ from, to, node }, { state, revealed }) {
      const footnote = footnoteOf(node)
      if (node.type !== "footnoteDefinition") {
        if (revealed) return to > from ? rawMark.range(from, to) : null
        const widget = FootnoteNumber.of(footnote, draw)
        return widget && to > from
          ? Decoration.replace({ widget }).range(from, to)
          : null
      }
      const { doc } = state
      const first = doc.lineAt(from)
      const out = []
      const last = doc.lineAt(to).number
      for (let number = first.number; number <= last; number++)
        out.push(definitionLine.range(doc.line(number).from))
      const label = /^\[\^[^\]]*\]:[ \t]*/.exec(state.sliceDoc(from, first.to))
      if (!label) return out
      const labelTo = from + label[0].length
      if (revealed && isRevealed(state, first.from, first.to))
        out.push(rawMark.range(from, labelTo))
      else if (footnote)
        out.push(
          Decoration.replace({
            widget: new DefinitionNumber(footnote.number),
          }).range(from, labelTo),
        )
      return out
    },
  }
}
