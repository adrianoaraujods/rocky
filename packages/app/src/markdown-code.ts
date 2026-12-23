import type { Extension, Range } from "@codemirror/state"
import { Decoration, EditorView, WidgetType } from "@codemirror/view"
import type {
  Construct,
  ConstructProvider,
} from "codemirror-obsidian-md/editor"

import { boxProviders } from "./markdown-boxes.ts"
import { DiagramWidget, isDiagram } from "./markdown-diagrams.ts"

// Code blocks and rules in a Markdown note's live preview. The lines of a code
// block's fences keep their place: the first shows the language and a button
// that copies the code, and the source of both shows with the cursor in the
// block.

const FENCE = /^(`{3,}|~{3,})[ \t]*([^\r\n]*)/

const COPY = "M6 6h7v7H6z M10 6V3H3v7h3"
const COPIED = "M3.5 8.5l3 3 6-7"

/** The first word of what follows the fence, as code editors write it. */
function languageOf(info: string): string {
  return /^[^\s{]+/.exec(info)?.[0] ?? ""
}

/** The language of a code block, and the button that copies it. */
class CodeHead extends WidgetType {
  private readonly language: string
  private readonly code: string

  constructor(language: string, code: string) {
    super()
    this.language = language
    this.code = code
  }

  eq(other: CodeHead) {
    return this.language === other.language && this.code === other.code
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument
    const head = doc.createElement("span")
    head.className = "rocky-code-head"
    const language = doc.createElement("span")
    language.className = "rocky-code-language"
    language.textContent = this.language
    const button = doc.createElement("button")
    button.type = "button"
    button.className = "rocky-code-copy"
    const show = (label: string, icon: string) => {
      button.setAttribute("aria-label", label)
      button.title = label
      button.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${icon}"/></svg>`
    }
    const failed = () => show("The code could not be copied", COPY)
    show("Copy code", COPY)
    let back: ReturnType<typeof setTimeout> | undefined
    // The text keeps the focus, and a phone its keyboard.
    button.addEventListener("mousedown", (event) => event.preventDefault())
    button.addEventListener("click", () => {
      clearTimeout(back)
      back = setTimeout(() => show("Copy code", COPY), 1500)
      // A page that is not served over HTTPS has no clipboard.
      if (!navigator.clipboard) return failed()
      navigator.clipboard
        .writeText(this.code)
        .then(() => show("Copied", COPIED), failed)
    })
    head.append(language, button)
    return head
  }

  ignoreEvent(event: Event) {
    return event.target instanceof Element
      ? event.target.closest("button") !== null
      : false
  }
}

const hidden = Decoration.replace({})
const rawMark = Decoration.mark({ class: "rocky-raw-mark" })

export const codeProvider: ConstructProvider = {
  name: "rocky-code",
  types: ["code"],
  decorate({ from, to, node }, { state, revealed }) {
    if (node.type !== "code") return null
    const { doc } = state
    const first = doc.lineAt(from)
    const fence = FENCE.exec(first.text.slice(from - first.from))
    if (!fence) return null
    if (
      !revealed &&
      node.value.trim() &&
      isDiagram(languageOf(fence[2] ?? ""))
    ) {
      const lead = first.text.slice(0, from - first.from)
      return Decoration.replace({
        widget: new DiagramWidget(node.value),
        block: true,
      }).range(/^[\s>]*$/.test(lead) ? first.from : from, to)
    }
    const openTo = from + fence[0].length
    const out: Range<Decoration>[] = []
    const head = (language: string) =>
      Decoration.widget({
        widget: new CodeHead(language, node.value),
        side: 1,
      }).range(openTo)
    if (revealed) out.push(rawMark.range(from, openTo), head(""))
    else out.push(hidden.range(from, openTo), head(languageOf(fence[2] ?? "")))
    const last = doc.lineAt(to)
    // A block that is not closed ends with its own code.
    const close = /(?<=^[\s>]*)(?:`{3,}|~{3,})[ \t]*\r?$/.exec(last.text)
    if (last.from > first.from && close?.[0].startsWith(fence[1] ?? ""))
      out.push((revealed ? rawMark : hidden).range(last.from + close.index, to))
    return out
  },
}

const codeBox = ({ type }: Construct) =>
  type === "code"
    ? { tagName: "div", attributes: { class: "rocky-code" } }
    : null

class RuleWidget extends WidgetType {
  eq() {
    return true
  }

  toDOM(view: EditorView) {
    const rule = view.dom.ownerDocument.createElement("span")
    rule.className = "rocky-rule"
    rule.setAttribute("role", "separator")
    return rule
  }

  ignoreEvent() {
    return false
  }
}

const rule = Decoration.replace({ widget: new RuleWidget() })

export const ruleProvider: ConstructProvider = {
  name: "rocky-rules",
  types: ["thematicBreak"],
  decorate: ({ from, to }, { revealed }) =>
    revealed || to <= from ? null : rule.range(from, to),
}

export const markdownCode: Extension = boxProviders.of(codeBox)
