/**
 * The HTML and the numbered tasks of a Markdown note in live preview, on a
 * real CodeMirror view.
 */
import htmlLinks from "../../../crates/rocky-core/tests/support/html-links.json"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { hasUrlScheme } from "@rocky/editor"
import { obsidianMd } from "codemirror-obsidian-md/editor"
import { afterEach, describe, expect, it } from "vitest"

import { decodeMarkdownDestination } from "./link-text.ts"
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

describe("links in HTML", () => {
  /** The vault core reads the same cases, for backlinks and renames. */
  it.each(htmlLinks as [string, string[]][])(
    "in %j are the ones the vault core finds",
    (text, expected) => {
      const links = parseMarkdownPreview(text)
        .flatMap(({ from, node }) => {
          if (node.type === "wikiLink" || node.type === "embed")
            return { from, target: node.value?.split(/\\?\|/)[0] }
          return node.type === "link" || node.type === "image"
            ? { from, target: decodeMarkdownDestination(node.url) }
            : []
        })
        .toSorted((a, b) => a.from - b.from)
      const targets = links.map(({ target = "" }) => target)
      // The core leaves links to the web out.
      expect(targets.filter((one) => !hasUrlScheme(one))).toEqual(expected)
    },
  )

  it("are drawn in its source, and shown as written at the cursor", async () => {
    const view = open(
      "a\n\n<div>\n[[Ideas|b]] [c <b>d</b>](Plan.md)\n</div>\n\n<!-- [[E]] -->\n",
    )
    expect(lines(view).slice(2, 7)).toEqual([
      "<div>",
      "b c <b>d</b>",
      "</div>",
      "",
      "<!-- E -->",
    ])
    expect(all(view, "a").map((one) => one.getAttribute("href"))).toEqual([
      "Ideas",
      "Plan.md",
      "E",
    ])
    view.focus()
    await wait()
    view.dispatch({
      selection: { anchor: view.state.doc.toString().indexOf("Ideas") },
    })
    expect(lines(view)[3]).toBe("[[Ideas|b]] c <b>d</b>")
  })

  it("never draw a picture, a note or another part of the HTML", () => {
    const view = open(
      "<div>\n![[Pic.png|300]] ![](Pic.png) **a** ==b==\n</div>\n",
    )
    expect(lines(view)[1]).toBe("Pic.png Pic.png **a** ==b==")
    expect(all(view, ".rocky-markdown-embed, strong, mark")).toEqual([])
  })

  it("have the address and the text they are written with", () => {
    const view = open(
      "<div>[a](https://x.example/?q=a<b) ![photo|300](Pic.png)</div>\n",
    )
    expect(lines(view)[0]).toBe("<div>a photo</div>")
    expect(all(view, "a")[0]?.getAttribute("href")).toBe(
      "https://x.example/?q=a<b",
    )
  })

  it("keep the tags in the text of a picture in a link", () => {
    const view = open("<div>[![a <b>x</b>](Pic.png)](Plan.md)</div>\n")
    expect(lines(view)[0]).toBe("<div>a <b>x</b></div>")
  })

  it("are drawn in their place in a list", () => {
    const view = open("- a\n    - <!--\n\n      x [[Ideas]] y\n      -->\n")
    expect(lines(view)[3]).toMatch(/^\s*x Ideas y$/)
  })

  it("in the address of a tag are drawn as written", () => {
    const view = open(
      `a <a href="My%20Note.md">b</a> <img src='pictures/a.png'>\n\n<div>\n<a href=../Plan.md#A>c</a> <a href="https://x.example/a.md">\n</div>\n`,
    )
    expect(lines(view)[0]).toBe(
      `a <a href="My%20Note.md">b</a> <img src='pictures/a.png'>`,
    )
    expect(lines(view)[3]).toBe(
      '<a href=../Plan.md#A>c</a> <a href="https://x.example/a.md">',
    )
    expect(
      all(view, "a").map((one) => [one.textContent, one.getAttribute("href")]),
    ).toEqual([
      ["My%20Note.md", "./My Note.md"],
      ["pictures/a.png", "./pictures/a.png"],
      ["../Plan.md#A", "../Plan.md#A"],
    ])
    expect(all(view, "img[src]")).toEqual([])
  })

  it("are drawn in the cells of a table", () => {
    const view = open(
      '| <!-- [[Ideas\\|b]] ![[Pic.png]] --> x | <span title="[t][ref]">y</span> |\n|---|---|\n| <img src="a.png"> | <u title="[[Plan]]">z</u> |\n\n[ref]: Ref.md\n',
    )
    expect(all(view, "th, td").map((one) => one.textContent)).toEqual([
      "<!-- b Pic.png --> x",
      '<span title="t">y</span>',
      '<img src="a.png">',
      "z",
    ])
    expect(
      all(view, "th a, td a").map((one) => one.getAttribute("href")),
    ).toEqual(["Ideas", "Pic.png", "Ref.md", "./a.png"])
    expect(all(view, ".rocky-markdown-embed, th img, td img")).toEqual([])
  })

  it("are kept beside a formatting tag that has one", () => {
    const view = open('a <u title="[[Ideas]]">b</u> c\n')
    expect(lines(view)[0]).toBe("a b c")
  })
})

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
