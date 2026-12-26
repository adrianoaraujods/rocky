import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

async function openNote(
  page: Page,
  text: string,
  files: Record<string, string> = {},
): Promise<Locator> {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown"],
    }),
    "Home.md": text,
    ...files,
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const editor = page.locator("[data-code-editor]")
  await expect(editor.locator(".cm-line").first()).toBeVisible()
  return editor
}

/** Puts the cursor at the start of the note, by the keyboard. */
async function toStart(page: Page, editor: Locator) {
  await editor.locator(".cm-content").first().focus()
  await page.keyboard.press("Control+Home")
}

const top = async (locator: Locator) => (await locator.boundingBox())?.y ?? NaN

test("a rule is a line, and dashes with the cursor on it", async ({ page }) => {
  const editor = await openNote(page, "One\n\n---\n\nTwo\n\n***\n")
  const content = editor.locator(".cm-content").first()
  await expect(content.getByRole("separator")).toHaveCount(2)
  await expect(content).not.toContainText("---")
  const below = await top(editor.getByText("Two"))

  await toStart(page, editor)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(content).toContainText("---")
  await expect(content.getByRole("separator")).toHaveCount(1)
  expect(await top(editor.getByText("Two"))).toBeCloseTo(below, 0)
})

test("a code block is one box, highlighted by its language, that copies its code", async ({
  page,
  context,
  browserName,
}) => {
  const source =
    "Before\n\n```js\nconst a = 1\n\nlet b = `x`\n```\n\n> ~~~\n> quoted\n> ~~~\n\nAfter\n"
  const editor = await openNote(page, source)
  const content = editor.locator(".cm-content").first()
  const box = editor.locator(".rocky-code").first()
  await expect(editor.locator(".rocky-code")).toHaveCount(2)
  await expect(box.locator(".cm-line")).toHaveCount(5)
  await expect(box.locator(".tok-keyword").first()).toHaveText("const")
  await expect(box.locator(".rocky-code-language")).toHaveText("js")
  await expect(content).not.toContainText("```")
  await expect(content).not.toContainText("~~~")
  await expect(box.locator(".cm-line").nth(1)).toHaveCSS("font-family", /mono/)

  if (browserName === "chromium")
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await box.hover()
  const copy = box.getByRole("button", { name: "Copy code" })
  await copy.click()
  await expect(box.getByRole("button", { name: "Copied" })).toBeVisible()
  if (browserName === "chromium")
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "const a = 1\n\nlet b = `x`",
    )

  // The fences show with the cursor in the block, and nothing moves.
  const code = await top(editor.getByText("let b"))
  const below = await top(editor.getByText("After"))
  await toStart(page, editor)
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown")
  await expect(box.locator(".cm-line").first()).toContainText("```js")
  await expect(box.locator(".cm-line").last()).toContainText("```")
  await expect(content).not.toContainText("~~~")
  expect(await top(editor.getByText("let b"))).toBeCloseTo(code, 0)
  expect(await top(editor.getByText("After"))).toBeCloseTo(below, 0)

  // A line added to the block is in it at once.
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await expect(box.locator(".cm-line")).toHaveCount(6, { timeout: 200 })
})

test("a callout folds by click and by key, and the file stays as it is", async ({
  page,
}) => {
  const source =
    "Top\n\n> [!warning]- Shut\n> hidden body\n\nMiddle\n\n> [!tip]+ Open\n> shown body\n\n> [!note] Plain\n> always\n\nEnd\n"
  const editor = await openNote(page, source)
  const callout = (type: string) => editor.locator(`[data-callout="${type}"]`)
  await expect(callout("warning").locator(".cm-line")).toHaveCount(1)
  await expect(editor.getByText("hidden body")).toHaveCount(0)
  await expect(editor.getByText("shown body")).toBeVisible()
  await expect(callout("note").getByRole("button")).toHaveCount(0)

  await callout("warning").getByRole("button", { name: "Open callout" }).click()
  await expect(editor.getByText("hidden body")).toBeVisible()
  const fold = callout("warning").getByRole("button", { name: "Fold callout" })
  await expect(fold).toHaveAttribute("aria-expanded", "true")
  await fold.press("Enter")
  await expect(editor.getByText("hidden body")).toHaveCount(0)
  await expect(
    callout("warning").getByRole("button", { name: "Open callout" }),
  ).toBeFocused()

  // From the text: down passes the folded body, and the keys open and fold it.
  await toStart(page, editor)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(callout("warning")).toContainText("[!warning]- Shut")
  await expect(editor.getByText("hidden body")).toHaveCount(0)
  await page.keyboard.press("Control+Shift+BracketRight")
  await expect(editor.getByText("hidden body")).toBeVisible()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Control+Shift+BracketLeft")
  await expect(editor.getByText("hidden body")).toHaveCount(0)
  // The cursor is back at the end of the title.
  await page.keyboard.type("!")
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe(source.replace("Shut", "Shut!"))
  await page.keyboard.press("Backspace")

  // Delete shows what it would have taken with it.
  await page.keyboard.press("Delete")
  await expect(editor.getByText("hidden body")).toBeVisible()
  await expect.poll(() => readBrowserVault(page, "Home.md")).toBe(source)
})

test("a callout's title shows its markup, and boxes nest", async ({ page }) => {
  const editor = await openNote(
    page,
    "Top\n\n> [!tip] **bold** $x$ [[Other]]\n> body\n>\n> > [!bug] Inside\n> > deep\n> >\n> > > quoted\n\n> one\n> > two\n",
    { "Other.md": "# Other\n" },
  )
  const tip = editor.locator('[data-callout="tip"]')
  const title = tip.locator(".callout-title").first()
  await expect(title.locator(".cm-obsidian-strong")).toHaveText("bold")
  await expect(title.locator(".katex")).toHaveCount(1)
  await expect(title).not.toContainText("**")
  await expect(tip.locator('[data-callout="bug"]')).toContainText("Inside")
  await expect(tip.locator('[data-callout="bug"] .rocky-quote')).toHaveText(
    "quoted",
  )
  await expect(editor.locator(".cm-content").first()).not.toContainText(">")
  await expect(
    editor.locator(".rocky-quote > .rocky-quote").getByText("two"),
  ).toBeVisible()

  // The title keeps its height with the cursor on it. The formula in it has
  // another height until its fonts are there.
  await page.evaluate(() => document.fonts.ready.then(() => {}))
  const body = await top(tip.getByText("body"))
  await toStart(page, editor)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(title).toContainText("> [!tip]")
  expect(await top(tip.getByText("body"))).toBeCloseTo(body, 0)

  await title.getByRole("link", { name: "Other" }).click()
  await expect(page.getByRole("tab", { name: "Other.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

test("the cursor stays out of a folded callout with Windows line breaks", async ({
  page,
}) => {
  const source =
    "Top\r\n\r\n> [!tip]- Shut\r\n> body\r\n\r\n> [!bug]- Alone\r\n"
  const editor = await openNote(page, source)
  const callout = editor.locator('[data-callout="tip"]')
  await expect(
    editor.locator('[data-callout="bug"]').getByRole("button"),
  ).toHaveCount(0)
  const box = await callout.locator(".cm-line").boundingBox()
  if (!box) throw new Error("The callout is not shown")

  // A click beside the title is on the title, and so is the End key.
  await page.mouse.click(box.x + box.width - 20, box.y + box.height / 2)
  await expect(callout).toContainText("[!tip]- Shut")
  await page.keyboard.type("1")
  await page.keyboard.press("End")
  await page.keyboard.type("2")
  await expect(editor.getByText("body")).toHaveCount(0)
  // Right goes on after the callout, and left comes back.
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.type("3")
  await expect(editor.getByText("body")).toHaveCount(0)
  const typed = source.replace("Shut", "Shut123")
  await expect.poll(() => readBrowserVault(page, "Home.md")).toBe(typed)

  // Enter starts a line of the body, which shows it.
  await page.keyboard.press("Enter")
  await expect(editor.getByText("body")).toBeVisible()
})

test("no single key changes the text of a folded callout", async ({ page }) => {
  const source = "Top\n\n> [!tip]- Shut\n> body\n# End\n"
  const editor = await openNote(page, source)
  const body = editor.getByText("body")
  const fold = async () => {
    await page.keyboard.press("Control+Shift+BracketLeft")
    await expect(body).toHaveCount(0)
  }
  const down = async (lines: number) => {
    for (let i = 0; i < lines; i++) await page.keyboard.press("ArrowDown")
  }
  await toStart(page, editor)
  await down(3)
  await page.keyboard.press("Home")
  await expect(body).toHaveCount(0)
  await page.keyboard.press("Backspace")
  await expect(body).toBeVisible()

  for (const keys of ["Alt+ArrowDown", "Alt+ArrowUp", "Alt+Shift+ArrowDown"]) {
    await page.keyboard.press("Control+Home")
    await down(2)
    await fold()
    await page.keyboard.press(keys)
    await expect(body, keys).toBeVisible()
  }

  // The end of the title is where a selection of its line ends.
  await page.keyboard.press("Control+Home")
  await down(2)
  await fold()
  await page.keyboard.press("Home")
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Shift+End")
  await page.keyboard.type("New")
  await expect(body).toHaveCount(0)
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe(source.replace("Shut", "New"))
})

test("inline Markdown shows as it reads, and as source with the cursor in it", async ({
  page,
}) => {
  const source =
    "Top\n\nA ==highlight\nover **two** lines== end\n\n~~struck~~ \\*escaped\\* a<br>b\n\nTitle\n=====\n\n> ==in a\n> [[Other]] quote==\n"
  const editor = await openNote(page, source, { "Other.md": "# Other\n" })
  const content = editor.locator(".cm-content").first()
  await expect(content.locator("mark").first()).toContainText("highlight")
  await expect(content.locator("mark .cm-obsidian-strong")).toHaveText("two")
  await expect(content.getByRole("link", { name: "Other" })).toBeVisible()
  await expect(content.locator("del")).toHaveText("struck")
  await expect(content).toContainText("*escaped*")
  for (const mark of ["==", "~~", "\\", "<br>"])
    await expect(content).not.toContainText(mark)

  await toStart(page, editor)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("End")
  await expect(content).toContainText("A ==highlight")
  await expect(content).toContainText("lines== end")
  expect(await readBrowserVault(page, "Home.md")).toBe(source)
})

test("footnotes are numbers that show what they say", async ({ page }) => {
  const source =
    "One^[Inline with **bold** and [[Other]]] two[^x] three[^none].\n\n[^x]: Defined *here*\n"
  const editor = await openNote(page, source, { "Other.md": "# Other\n" })
  const content = editor.locator(".cm-content").first()
  await expect(content).toContainText("three[^none]")
  await expect(content).not.toContainText("Inline")
  await expect(content.locator(".rocky-footnote-definition")).toHaveText(
    "2. Defined here",
  )

  const second = content.getByRole("button", { name: "Footnote 2" })
  const box = page.getByRole("dialog", { name: "Footnote 2" })
  await second.click()
  await expect(box).toHaveText("Defined here")
  await expect(box.locator(".cm-obsidian-em")).toHaveText("here")
  await second.click()
  await expect(box).toHaveCount(0)

  // By the keyboard, and back.
  await second.press("Enter")
  await expect(box).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(box).toHaveCount(0)
  await expect(second).toBeFocused()

  await toStart(page, editor)
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight")
  await expect(content).toContainText("^[Inline with")

  await page.keyboard.press("Control+Home")
  await content.getByRole("button", { name: "Footnote 1" }).click()
  await page
    .getByRole("dialog", { name: "Footnote 1" })
    .getByRole("link", { name: "Other" })
    .click()
  await expect(page.getByRole("tab", { name: "Other.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  expect(await readBrowserVault(page, "Home.md")).toBe(source)
})

test("a footnote in a table has the note's number, and its text goes with the tab", async ({
  page,
}) => {
  const source =
    "Zero^[Nil]\n\n| A[^t] | B |\n| - | - |\n| c | d |\n\n[^t]: In a [table][o]\n\n[o]: Other.md\n"
  const editor = await openNote(page, source, { "Other.md": "# Other\n" })
  const cell = editor.locator("th").first()
  await cell.getByRole("button", { name: "Footnote 2" }).click()
  const box = page.getByRole("dialog", { name: "Footnote 2" })
  await expect(box).toHaveText("In a table")
  await expect(box.getByRole("link", { name: "Other.md" })).toBeVisible()
  await expect(cell.locator(".cm-editor")).toHaveCount(0)
  await box.getByRole("link", { name: "Other.md" }).click()
  await expect(page.locator(".rocky-footnote-text")).toHaveCount(0)
  expect(await readBrowserVault(page, "Home.md")).toBe(source)
})

test("embeds of parts of a note are what they name, with no lines between", async ({
  page,
}) => {
  const editor = await openNote(
    page,
    "![[Other#One]]\n![[Other#Two]]\n![[Other#Gone]]\n![[Other#^id]]\n![[Other#^item]]\n![[Other#^no]]\n\n> [!note] Box\n> ![[Other#One]]\n",
    {
      "Other.md":
        "# Other\n\n## One\n\nfirst[^f]\n\n\n## Two\n\nsecond ^id\n\n- a\n  - b ^item\n    - c\n\nlast\n\n[^f]: Said\n",
    },
  )
  const embeds = editor.locator(".rocky-embedded-note")
  await expect(embeds).toHaveCount(7)
  await expect(embeds.nth(0)).toHaveText("Onefirst1")
  await expect(embeds.nth(1)).toContainText("Twosecond")
  await expect(embeds.nth(2)).toHaveText("Nothing in this note matches “Gone”")
  await expect(embeds.nth(3)).toHaveText("second ")
  await expect(embeds.nth(4)).toHaveText(/b.*c$/)
  await expect(embeds.nth(5)).toHaveText("Nothing in this note matches “^no”")
  await expect(editor.getByRole("link").first()).toHaveText("Other > One")

  const lines = await editor
    .locator(".cm-line:has(> .rocky-markdown-embed)")
    .evaluateAll((elements) =>
      elements.map((line) => {
        const box = line.getBoundingClientRect()
        const embed = line
          .querySelector(".rocky-markdown-embed")
          ?.getBoundingClientRect()
        return [
          embed && embed.top - box.top,
          embed && box.bottom - embed.bottom,
        ]
      }),
    )
  expect(lines).toHaveLength(7)
  for (const [above, below] of lines) {
    expect(above).toBeLessThan(2)
    expect(below).toBeLessThan(2)
  }
})

test("a Mermaid block is its diagram, and code with the cursor in it or when it cannot be drawn", async ({
  page,
}) => {
  const source =
    'Text\n\n```mermaid\nflowchart LR\n  A[One] --> B[Two]\n```\n\n> ```mermaid\n> pie\n> "a": 1\n> ```\n\n```mermaid\nflowchart LR\n  A --> [\n```\n\nEnd\n'
  const editor = await openNote(page, source)
  const content = editor.locator(".cm-content").first()
  const drawn = editor.locator(".rocky-diagram[data-drawn]")
  await expect(drawn).toHaveCount(2, { timeout: 30_000 })
  await expect(editor.locator(".rocky-diagram-error")).toContainText(
    "This diagram could not be drawn",
  )
  const image = drawn.first().getByRole("img", { name: "Mermaid diagram" })
  await expect(image).toHaveCount(1)
  await expect
    .poll(() => image.evaluate((one: HTMLImageElement) => one.naturalWidth))
    .toBeGreaterThan(50)
  await expect(content).not.toContainText("pie")

  await image.click()
  await expect(content).toContainText("--> B[Two]")
  await expect(drawn).toHaveCount(1)
  await toStart(page, editor)
  await expect(drawn).toHaveCount(2)

  // The arrow keys go in as well.
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(content).toContainText("--> B[Two]")
  expect(await readBrowserVault(page, "Home.md")).toBe(source)
})

test("a hostile Mermaid diagram runs no script and reaches no network", async ({
  page,
}) => {
  // A real server: a browser also reports the requests that it refuses.
  const asked: (string | undefined)[] = []
  const server = createServer((request, response) => {
    asked.push(request.url)
    response.end()
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const web = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // Script that ran in the diagram's frame could still say so to the page.
  await page.addInitScript(() => {
    window.addEventListener("message", ({ data }) => {
      if (data === "hacked") document.documentElement.dataset.hacked = ""
    })
  })
  const run = "top.postMessage('hacked','*')"
  const diagrams = [
    `%%{init: {"securityLevel": "loose", "htmlLabels": true, "themeCSS": "* { background: url(${web}/css) }"}}%%\nflowchart LR\n  A["<img src=x onerror=${run}><script>${run}</script>"] --> B[Two]\n  click B "javascript:${run}"\n  style A fill:url(${web}/fill)`,
    `flowchart LR\n  C@{ img: "${web}/image.png", label: "Three" }`,
    `sequenceDiagram\n  A->>B: <svg onload=${run}><iframe src="${web}/frame"></iframe>`,
  ]
  const source = diagrams
    .map((diagram) => `\`\`\`mermaid\n${diagram}\n\`\`\`\n`)
    .join("\nText\n\n")
  const editor = await openNote(page, `Text\n\n${source}`)
  // Each was tried: it is drawn, or it is code with the reason.
  await expect(
    editor.locator(
      ".rocky-diagram[data-drawn], .rocky-diagram:has(.rocky-diagram-error)",
    ),
  ).toHaveCount(3, { timeout: 30_000 })
  await expect(
    editor.locator(".rocky-diagram[data-drawn]").first(),
  ).toBeVisible()
  await page.waitForTimeout(500)
  expect(asked).toEqual([])
  // The page itself does reach it, so silence means something.
  await page.evaluate((url) => fetch(url, { mode: "no-cors" }), `${web}/page`)
  expect(asked).toEqual(["/page"])
  server.close()
  await expect(page.locator("html")).not.toHaveAttribute("data-hacked")
  await expect(page.locator("body > iframe")).toHaveAttribute(
    "sandbox",
    "allow-scripts",
  )
  expect(await readBrowserVault(page, "Home.md")).toBe(`Text\n\n${source}`)
})

test("a note without a diagram does not load Mermaid", async ({ page }) => {
  const scripts: string[] = []
  page.on("request", (request) => scripts.push(request.url()))
  const editor = await openNote(page, "```js\nlet x = 1\n```\n")
  await expect(editor.locator(".tok-keyword")).toHaveText("let")
  expect(scripts.filter((url) => /mermaid/i.test(url))).toEqual([])
})

test("numbered tasks, prices, formatting tags and leaving a quote", async ({
  page,
}) => {
  const text =
    "Start\n\n1. [ ] one\n2. [x] two\n\nFrom $5 to $6, $x$ <kbd>K</kbd> <a href=x>y</a>\n\n<div>z</div>\n$$\nw\n$$\n\n> quote\n"
  const editor = await openNote(page, text)
  const content = editor.locator(".cm-content").first()
  await expect(content).toContainText("From $5 to $6")
  await expect(content.locator(".katex")).toHaveCount(2)
  await expect(content.locator("kbd")).toHaveText("K")
  await expect(content).toContainText("<a href=x>y</a>")

  const boxes = content.getByRole("checkbox")
  await expect(boxes).toHaveCount(2)
  await boxes.first().click()
  await expect(boxes.first()).toBeChecked()
  await expect(content).toContainText("1. one")
  const checked = text.replace("[ ]", "[x]")
  await expect.poll(() => readBrowserVault(page, "Home.md")).toBe(checked)

  await content.getByText("quote").click()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await page.keyboard.type("out")
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe(checked.replace("> quote\n", "> quote\n\nout\n"))
  await expect(content.locator(".rocky-quote")).toHaveText("quote")
})
