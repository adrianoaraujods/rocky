/**
 * The HTML and the numbered tasks of a Markdown note in live preview, on a
 * real CodeMirror view.
 */
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { obsidianMd } from "codemirror-obsidian-md/editor"
import { afterEach, describe, expect, it } from "vitest"

import { parseMarkdownPreview } from "./markdown-parse.ts"
import { markdownPreview } from "./markdown-preview.ts"

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.remove()
    view.destroy()
  }
})

function open(doc: string, embedded = false) {
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement("div")),
    state: EditorState.create({
      doc,
      extensions: [
        embedded
          ? [
              EditorState.readOnly.of(true),
              EditorState.changeFilter.of(() => false),
            ]
          : [],
        obsidianMd(doc, { parser: parseMarkdownPreview, idleMs: 0 }),
        markdownPreview(
          {
            client: {
              readFile: async () => null,
              resolveLink: async () => ({ status: "missing", heading: null }),
            },
            follow() {},
            openWeb: () => false,
          },
          ["N.md"],
          embedded,
        ),
      ],
    }),
  })
  views.push(view)
  return view
}

const wait = () => new Promise((resolve) => setTimeout(resolve, 30))
const lines = (view: EditorView) =>
  [...view.contentDOM.querySelectorAll(".cm-line")].map(
    (line) => line.textContent,
  )
const all = (view: EditorView, selector: string) => [
  ...view.contentDOM.querySelectorAll(selector),
]

describe("inline HTML", () => {
  it.each("kbd sub sup u mark small b strong i em s del".split(" "))(
    "draws <%s>",
    (tag) => {
      const view = open(`a <${tag}>b *c*</${tag}> d\n`)
      expect(lines(view)[0]).toBe("a b c d")
      expect(all(view, tag).map((one) => one.textContent)).toContain("b c")
    },
  )

  it("draws a tag in a tag, in capitals, in a table and in a link's text", () => {
    const view = open(
      "H<SUB>2</SUB>O <u>a <b>b</b></u> [x<sup>2</sup>](y)\n\n| a<sup>2</sup> |\n|---|\n| <kbd>*K*</kbd> <x>y</x> |\n",
    )
    expect(lines(view)[0]).toBe("H2O a b x2")
    expect(all(view, "sub")[0]?.textContent).toBe("2")
    expect(all(view, "u")[0]?.textContent).toBe("a b")
    expect(all(view, "u b, b u")[0]?.textContent).toBe("b")
    expect(all(view, "th sup")[0]?.textContent).toBe("2")
    expect(all(view, "td kbd em")[0]?.textContent).toBe("K")
    expect(all(view, "td")[0]?.textContent).toBe("K <x>y</x>")
  })

  it("shows the tags while the cursor is in them", async () => {
    const view = open("a <kbd>b</kbd> d\n")
    view.focus()
    await wait()
    view.dispatch({ selection: { anchor: 8 } })
    expect(lines(view)[0]).toBe("a <kbd>b</kbd> d")
    view.dispatch({ selection: { anchor: 0 } })
    expect(lines(view)[0]).toBe("a b d")
  })

  it("takes no attribute from the note", () => {
    const view = open(
      `<b onclick="x()" style="color:red" class='a>b' id=q>c</b>\n\n| <i onmouseover="x()" class=a>d</i> |\n|---|\n`,
    )
    const bold = all(view, "b")[0]
    const italic = all(view, "th i")[0]
    expect(bold?.textContent).toBe("c")
    expect(bold?.getAttributeNames()).toEqual([])
    expect(italic?.textContent).toBe("d")
    expect(italic?.getAttributeNames()).toEqual([])
  })

  it.each([
    "<script>alert(1)</script> x",
    'a <img src="x" onerror="alert(1)"> b',
    'a <a href="javascript:alert(1)">b</a> c',
    "a <iframe>b</iframe> c",
    "a <span>b</span> c",
    "a <svg>b</svg> c",
    "a <kbd>b c",
    "a b</kbd> c",
    "a <kbd></kbd> c",
    "a <kbd/>b c",
    "a <b>b</i> c",
    "a <kbd-x>b</kbd-x> c",
  ])("leaves other HTML as its source: %s", (source) => {
    const view = open(`${source}\n\n| ${source} |\n|---|\n`)
    expect(lines(view)[0]).toBe(source)
    expect(all(view, "th")[0]?.textContent).toBe(source)
    expect(
      all(
        view,
        "script, th img, .cm-line > img[src], a, iframe, th svg, kbd, b, i",
      ),
    ).toEqual([])
  })

  it("pairs tags in a text, not over blocks nor in half", () => {
    const quote = open("> <b>\n>\n> text\n>\n> </b>\n")
    expect(all(quote, "b")).toEqual([])
    expect(quote.contentDOM.textContent).toContain("<b>")
    expect(lines(open("[The <b> *tag*](Tags.md)\n"))[0]).toBe("The <b> tag")
  })

  it("pairs tags that cross as well as it can", () => {
    const view = open("<b>a<i>b</b>c</i>\n")
    expect(all(view, "b")[0]?.textContent).toBe("a<i>b")
    expect(lines(view)[0]).toBe("a<i>bc</i>")
  })
})

const box = (view: EditorView, index = 0) =>
  all(view, "input[type=checkbox]")[index] as HTMLInputElement

describe("a numbered task", () => {
  it("has a checkbox, and keeps its number", async () => {
    const view = open("1. [ ] one\n2. [x] two\n10) [X] ten\n\n> 1. [ ] in\n")
    expect(lines(view)).toEqual(
      ["1. one", "2. two", "10) ten", "", "in", ""].map((line) =>
        line === "in" ? "1. in" : line,
      ),
    )
    expect(
      all(view, "input").map((one) => (one as HTMLInputElement).checked),
    ).toEqual([false, true, true, false])
    expect(all(view, ".cm-obsidian-task-done")).toHaveLength(2)

    box(view).click()
    expect(view.state.doc.line(1).text).toBe("1. [x] one")
    expect(box(view).checked).toBe(true)
    await wait()
    expect(box(view).checked).toBe(true)
    box(view, 2).click()
    await wait()
    expect(view.state.doc.line(3).text).toBe("10) [ ] ten")
    expect(box(view, 2).checked).toBe(false)
  })

  it("shows its source while the cursor is on its line", async () => {
    const view = open("1. [ ] one\n2. [ ] two\n")
    view.focus()
    await wait()
    view.dispatch({ selection: { anchor: 9 } })
    expect(lines(view).slice(0, 2)).toEqual(["1. [ ] one", "2. two"])
  })

  it("only shows in an embedded note", () => {
    const view = open("1. [ ] one\n", true)
    box(view).click()
    expect(box(view).checked).toBe(false)
    expect(view.state.doc.toString()).toBe("1. [ ] one\n")
  })
})
