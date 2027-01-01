import type { LinkResolution } from "@rocky/client"
import { expect, it } from "vitest"

import { markdownPage } from "./markdown-page.ts"

/** The page of a note in a vault with the `files` given. */
async function pageOf(text: string, files: Record<string, string> = {}) {
  const page = await markdownPage(
    { path: "Home.md", title: "Home", text },
    {
      readFile: async (path) => {
        const file = files[path]
        return file === undefined ? null : new TextEncoder().encode(file)
      },
      resolveLink: async (_from, target): Promise<LinkResolution> => {
        const [name = ""] = target.split("#")
        const path = [name, `${name}.md`].find((one) => one in files)
        if (path === undefined) return { status: "missing", heading: null }
        const at = files[path]?.indexOf("# Part") ?? -1
        const heading =
          target.includes("#Part") && at >= 0
            ? { text: "Part", level: 1, offset: at }
            : null
        return { status: "resolved", path, heading } as LinkResolution
      },
    },
    () => ({}),
  )
  return page
}

const textOf = (element: Element | null | undefined) =>
  element?.textContent?.replace(/\s+/g, " ").trim()

it("leaves out the properties and the comments", async () => {
  const { body, title } = await pageOf(
    "---\ntitle: Secret\n---\n\nShown %%not this%% text\n\n%%\n# Nor this\n\n- or this\n%%\n\n<!-- nor that -->\n\nLast ^id\n",
  )
  expect(title).toBe("Home")
  expect(textOf(body)).toBe("Shown text Last")
})

it("has headings, lists, tasks, quotes and rules as elements", async () => {
  const { body } = await pageOf(
    "# One\n\nTwo\n===\n\n- a\n  - b\n\n3. c\n4. [x] d\n\n> quoted\n\n---\n",
  )
  expect([...body.querySelectorAll("h1")].map(textOf)).toEqual(["One", "Two"])
  expect(textOf(body.querySelector("ul ul > li"))).toBe("b")
  expect(body.querySelector("ol")?.getAttribute("start")).toBe("3")
  expect(
    body.querySelector<HTMLInputElement>("ol input")?.hasAttribute("checked"),
  ).toBe(true)
  expect(textOf(body.querySelector(".rocky-quote"))).toBe("quoted")
  expect(body.querySelectorAll("hr")).toHaveLength(1)
})

it("keeps the line breaks of a paragraph, as live preview does", async () => {
  const { body } = await pageOf("one\ntwo  \nthree<br>four\n")
  expect(body.querySelectorAll("p")).toHaveLength(1)
  expect(body.querySelectorAll("p br")).toHaveLength(3)
})

it("has a folded callout open, and the callout in it", async () => {
  const { body } = await pageOf(
    "> [!warning]- Mind **this**\n> Inside\n> > [!tip]-\n> > Deeper\n",
  )
  const [outer, inner] = body.querySelectorAll<HTMLElement>(".callout")
  expect(outer?.dataset.callout).toBe("warning")
  expect(textOf(outer?.querySelector(".callout-title"))).toBe("Mind this")
  expect(inner?.dataset.callout).toBe("tip")
  expect(textOf(inner)).toBe("TipDeeper")
  expect(body.querySelector("details, summary, button")).toBeNull()
})

it("has highlights in their colours, over several lines too", async () => {
  const { body } = await pageOf(
    "==plain== ==🔴red== ==🟢a **bold** one==\n\n==over\nlines==\n",
  )
  const marks = [...body.querySelectorAll("mark")]
  expect(marks.map((mark) => [textOf(mark), mark.dataset.highlight])).toEqual([
    ["plain", undefined],
    ["red", "red"],
    ["a bold one", "green"],
    ["over lines", undefined],
  ])
  expect(marks[2]?.querySelector("strong")).not.toBeNull()
})

it("links to the web, and to nothing in the vault", async () => {
  const { body } = await pageOf(
    "[site](https://example.com/a?b=1&c) https://auto.example <https://angle.example> [ref][r] [me](mailto:me@example.com)\n[[Ideas|an idea]] [note](Ideas.md) [bad](javascript:alert(1)) ![web](https://example.com/p.png)\n\n[r]: https://ref.example\n",
  )
  expect([...body.querySelectorAll("a")].map((a) => a.href)).toEqual([
    "https://example.com/a?b=1&c",
    "https://auto.example/",
    "https://angle.example/",
    "https://ref.example/",
    "mailto:me@example.com",
    "https://example.com/p.png",
  ])
  expect(textOf(body)).toContain("an idea note bad web")
})

it("shows raw HTML as its source, but for tags that format text", async () => {
  const { body, documentElement } = await pageOf(
    'a <b onclick="x()">bold</b> <img src=x onerror="hack()"> [[Ideas]]\n\n<script>hack()</script>\n\n<div onclick="hack()">\n<a href="https://example.com">x</a>\n</div>\n\n| <img src=x onerror=hack()> |\n|---|\n| <iframe srcdoc="<script>hack()</script>"> |\n',
  )
  expect(textOf(body.querySelector("b"))).toBe("bold")
  expect(textOf(body)).toContain("<script>hack()</script>")
  expect(body.textContent).toContain(
    '<div onclick="hack()">\n<a href="https://example.com">x</a>\n</div>',
  )
  expect(
    documentElement.querySelector("script, img, iframe, object, a"),
  ).toBeNull()
  for (const element of documentElement.querySelectorAll("*"))
    for (const { name } of element.attributes) expect(name).not.toMatch(/^on/)
})

it("forbids scripts and the network in the page itself", async () => {
  const { head } = await pageOf("text")
  const policy = head.querySelector("meta[http-equiv]")?.getAttribute("content")
  expect(policy).toContain("default-src 'none'")
  expect(policy).not.toContain("script-src")
})

it("has tables with their maths, and their links by name", async () => {
  const { body } = await pageOf(
    "| a | b |\n|:-:|---|\n| $x \\| y$ | [[Ideas\\|named]] |\n",
  )
  expect(textOf(body.querySelector("th"))).toBe("a")
  expect(body.querySelector("td .katex")).not.toBeNull()
  expect(textOf(body.querySelectorAll("td")[1])).toBe("named")
})

it("has maths, and what cannot be read as it is written", async () => {
  const { body } = await pageOf("in $a^2$ line\n\n$$\nb\n$$\n\n$\\nope$\n")
  expect(body.querySelectorAll(".katex")).toHaveLength(3)
  expect(body.querySelectorAll(".rocky-display-math .katex")).toHaveLength(1)
  expect(textOf(body)).toContain("\\nope")
})

it("has code in its colours, and its language", async () => {
  const { body } = await pageOf('```js\nconst a = "<b>"\n\nb()\n```\n')
  const code = body.querySelector(".rocky-code")
  expect(textOf(code?.querySelector(".rocky-code-language"))).toBe("js")
  expect(textOf(code?.querySelector(".tok-keyword"))).toBe("const")
  expect(code?.querySelector("pre")?.textContent).toBe('const a = "<b>"\n\nb()')
})

it("has the footnotes at the end, by where each is first named", async () => {
  const { body } = await pageOf(
    "One[^b] two^[inline *text*] three[^a] again[^b].\n\n[^a]: Text **a**\n[^b]: Text b\n\n    more b\n[^unused]: Never named\n",
  )
  expect([...body.querySelectorAll("p sup")].map(textOf)).toEqual([
    "1",
    "2",
    "3",
    "1",
  ])
  expect([...body.querySelectorAll("[data-footnotes] li")].map(textOf)).toEqual(
    ["Text b more b", "inline text", "Text a"],
  )
  expect(textOf(body)).toContain("[^unused]: Never named")
})

it("embeds notes, parts of notes, pictures and texts", async () => {
  const { body } = await pageOf(
    "![[Whole]]\n\n![[Parts#Part]]\n\n![[pic.svg|120x60]]\n\n![A size|50](pic.svg)\n\n![[a.txt]]\n\n![[Gone]]\n\n![[Parts#Nope]]\n",
    {
      "Whole.md": "---\na: 1\n---\nWhole ![[Whole]] [^1]\n\n[^1]: its own\n",
      "Parts.md": "Before\n\n# Part\n\nThe part\n\n# After\n",
      "pic.svg": "<svg/>",
      "a.txt": "plain <b>",
    },
  )
  const [whole, part, nope] = body.querySelectorAll(".rocky-embedded-note")
  expect(textOf(whole)).toBe("Whole Whole 1 its own")
  expect(textOf(part)).toBe("Part The part")
  expect(textOf(nope)).toBe("Nothing in this note matches “Nope”")
  const images = [...body.querySelectorAll("img")]
  expect(images.map(({ src }) => src.slice(0, 26))).toEqual([
    "data:image/svg+xml;base64,",
    "data:image/svg+xml;base64,",
  ])
  expect(images.map((image) => image.getAttribute("width"))).toEqual([
    "120",
    "50",
  ])
  expect(textOf(body.querySelector(".rocky-embedded-text"))).toBe("plain <b>")
  expect(textOf(body)).toContain("Gone")
})

/** What a browser makes of the page, which it is given as HTML. */
const asParsed = (page: Document) =>
  new DOMParser().parseFromString(page.documentElement.outerHTML, "text/html")

it("is the same once it is read as HTML", async () => {
  const page = await pageOf(
    "a ![[Whole]] b $$x$$ c\n\n- [x] **![[Whole]]**\n\n> [!note] ![[Whole]]\n> $$y$$\n",
    { "Whole.md": "Text\n\n- list\n\n| t |\n|---|\n" },
  )
  expect(page.querySelectorAll(".rocky-embedded-note table")).toHaveLength(3)
  expect(asParsed(page).body.innerHTML).toBe(page.body.innerHTML)
})

it("has the preview's styles win, in whichever order the build has them", async () => {
  // As the desktop's build links them. The layer named first is the weakest.
  const sheets = ["rocky-markdown", "base", "utilities"].map((layer) => {
    const sheet = document.createElement("style")
    sheet.textContent = `@layer ${layer} { h1 { margin: 0 } }`
    return sheet
  })
  document.head.append(...sheets)
  try {
    const { head } = await pageOf("# One\n")
    const css = [...head.querySelectorAll("style")]
      .map((sheet) => sheet.textContent)
      .join("\n")
    const layers = [...css.matchAll(/@layer ([^;{]+)/g)].flatMap(
      ([, names = ""]) => names.split(",").map((name) => name.trim()),
    )
    const order = [...new Set(layers)]
    expect(order.at(-1)).toBe("rocky-markdown")
    expect(order.indexOf("base")).toBeLessThan(order.indexOf("utilities"))
  } finally {
    for (const sheet of sheets) sheet.remove()
  }
})
