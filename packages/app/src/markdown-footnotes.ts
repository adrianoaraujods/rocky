import { Decoration, type EditorView, WidgetType } from "@codemirror/view"
import {
  type ConstructProvider,
  isRevealed,
} from "codemirror-obsidian-md/editor"

import { footnoteOf } from "./markdown-parse.ts"

// Footnotes in a Markdown note's live preview: `[^1]` and `^[text]` are a
// number, and pressing it shows what the footnote says.

/** Draws Markdown in `parent`, and returns what lets go of it. */
export type DrawMarkdown = (parent: HTMLElement, source: string) => () => void

/** Shows a footnote's text beside its number until something else is done. */
function showFootnote(
  view: EditorView,
  button: HTMLElement,
  label: string,
  source: string,
  draw: DrawMarkdown,
  focus: boolean,
): HTMLElement {
  const doc = view.dom.ownerDocument
  const box = doc.createElement("div")
  box.className = "rocky-footnote-text"
  box.popover = "auto"
  box.tabIndex = -1
  box.setAttribute("role", "dialog")
  box.setAttribute("aria-label", label)
  view.dom.append(box)
  const release = draw(box, source)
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
  box.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState !== "closed") return
    doc.removeEventListener("scroll", onScroll, { capture: true })
    sizes.disconnect()
    release()
    box.remove()
  })
  box.showPopover()
  place()
  if (focus) box.focus({ preventScroll: true })
  return box
}

class FootnoteNumber extends WidgetType {
  private readonly number: number
  private readonly source: string
  private readonly draw: DrawMarkdown

  constructor(number: number, source: string, draw: DrawMarkdown) {
    super()
    this.number = number
    this.source = source
    this.draw = draw
  }

  eq(other: FootnoteNumber) {
    return (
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
      else
        shown = showFootnote(view, button, label, this.source, this.draw, byKey)
    })
    raised.append(button)
    return raised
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
        // One that nothing defines is only text.
        if (footnote?.source === undefined || to <= from) return null
        const { number, source } = footnote
        return Decoration.replace({
          widget: new FootnoteNumber(number, source, draw),
        }).range(from, to)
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
