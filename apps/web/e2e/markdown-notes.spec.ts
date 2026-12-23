import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "markdown"] })
const IDEAS =
  "---\ntitle: Big Ideas\naliases: [Thoughts]\n---\n# Ideas\n\n## Big Plan {#plan}\n"

test("with the plugin on, .md files are notes: listed, flagged beside a .typ of the same name, shown with their frontmatter", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Ideas.md": IDEAS,
    "Dup.md": "# Dup\n",
    "Dup.typ": "= Dup\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  // Dup.md and Dup.typ share a note name, so each is flagged.
  await expect(
    tree.getByRole("img", { name: /Other notes are also named "Dup"/ }),
  ).toHaveCount(2)

  await tree.getByRole("button", { name: "Ideas", exact: true }).click()
  const editor = page.locator("[data-code-editor] .cm-content")
  await expect(editor).toContainText("Big Plan")
  // The frontmatter shows as properties above the editor, and only there.
  const panel = page.getByRole("region", { name: "Properties" })
  await expect(panel.getByRole("textbox", { name: "title" })).toHaveValue(
    "Big Ideas",
  )
  await expect(editor).not.toContainText("title: Big Ideas")

  // Editing a property writes the frontmatter, not a Typst header.
  await panel.getByRole("textbox", { name: "title" }).fill("Huge Ideas")
  await panel.getByRole("textbox", { name: "title" }).press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Ideas.md"))
    .toContain("---\ntitle: Huge Ideas\n")
})

test("a .md file is a plain file while the plugin is off, and a note once it is switched on", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.md": "# Ideas\n",
    "Home.typ": "= Home\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  await expect(
    tree.getByRole("button", { name: "Home", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toHaveCount(0)

  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("tab", { name: "Plugins" }).click()
  await settings.getByRole("switch", { name: "Markdown notes" }).check()
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain("markdown")
  await page.keyboard.press("Escape")

  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
})

test("Ctrl+K in a Markdown note writes a wikilink, and renaming the note rewrites Typst links, Markdown links and wikilinks", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Home.md": "Go: ",
    "Ideas.md": "# Ideas\n",
    "Typst.typ": '#link("Ideas.md")[to ideas]',
    "Mark.md": "[a](Ideas.md) and [[Ideas]]\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  await tree.getByRole("button", { name: "Home", exact: true }).click()

  const editor = page.locator("[data-code-editor] .cm-content")
  await editor.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.press("Control+k")
  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await picker.getByLabel("Filter files").fill("Ideas")
  await picker.getByRole("button", { name: /Ideas/ }).first().click()
  // Ideas has a heading; the whole note is the first entry.
  await page
    .getByRole("dialog", { name: "Link to a heading in Ideas" })
    .getByRole("button", { name: "Whole note" })
    .click()
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe("Go: [[Ideas]]")

  await tree.getByRole("button", { name: "Rename Ideas" }).click()
  const field = tree.getByRole("textbox", { name: "New name for Ideas" })
  await field.fill("My Thoughts")
  await field.press("Enter")
  // The rewrite preview asks before changing the other notes.
  await page
    .getByRole("dialog", { name: "Update links?" })
    .getByRole("button", { name: "Update links", exact: true })
    .click({ timeout: 60_000 })

  await expect
    .poll(() => readBrowserVault(page, "Mark.md"))
    .toBe("[a](My%20Thoughts.md) and [[My Thoughts]]\n")
  await expect
    .poll(() => readBrowserVault(page, "Typst.typ"))
    .toBe('#link("My Thoughts")[to ideas]')
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe("Go: [[My Thoughts]]")
})

test("Markdown opens in live preview, follows vault chips and embeds, and saves the original source", async ({
  page,
}) => {
  const source = [
    "# Home",
    "",
    "[Plan](My%20Plan.md) and [[My Plan|Wiki alias]]",
    "",
    "[Reference][plan]",
    "",
    "[plan]: My%20Plan.md",
    "",
    "[[Absent]] and [[Dup]]",
    "",
    "![[pixel.png]]",
    "",
    "![[My Plan]]",
    "",
    "![[details.txt]]",
    "",
    "> [!note] Remember",
    "> ==highlighted== %%private%% and $x^2$",
    "",
    "$$",
    "y = x^2",
    "$$",
    "",
  ].join("\r\n")
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Home.md": source,
    "Plans/My Plan.md":
      "# Plan heading\n\n**Embedded plan body**\n\n[Related file](./inside.txt)\n",
    "Plans/inside.txt": "Relative to the embedded note",
    "Dup.md": "# First\n",
    "Dup.typ": "= Second\n",
    "details.txt": "File contents",
    "pixel.png": [
      ...Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV1sAAAAASUVORK5CYII=",
        "base64",
      ),
    ],
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const editor = page.locator("[data-code-editor]")
  const content = editor.locator(".cm-content").first()
  const sourceToggle = page.getByRole("button", { name: "Source", exact: true })
  await expect(sourceToggle).toHaveAttribute("aria-pressed", "false")
  const markdownChip = editor
    .getByRole("link", { name: "My Plan.md", exact: true })
    .filter({ hasText: /^Plan$/ })
  await expect(markdownChip).toHaveText("Plan")
  await expect(editor.getByText("Reference", { exact: true })).toHaveAttribute(
    "data-link-state",
    "resolved",
  )
  await expect(editor.getByText("Wiki alias", { exact: true })).toHaveAttribute(
    "data-link-state",
    "resolved",
  )
  await expect(editor.getByRole("link", { name: "Absent" })).toHaveAttribute(
    "data-link-state",
    "missing",
  )
  const ambiguous = editor.getByRole("link", { name: "Dup", exact: true })
  await expect(ambiguous).toHaveAttribute("data-link-state", "ambiguous")
  await expect(editor.getByRole("link", { name: "details.txt" })).toBeVisible()
  await expect(editor.locator(".rocky-embedded-text")).toHaveText(
    "File contents",
  )
  await expect(editor.locator(".rocky-embedded-note")).toContainText(
    "Embedded plan body",
  )
  const image = editor.getByRole("img", { name: "pixel.png" })
  await expect(image).toBeVisible()
  await expect
    .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBe(1)
  await expect(editor.locator(".callout-title")).toHaveText("Remember")
  await expect(editor.locator("mark")).toHaveText("highlighted")
  await expect(content).not.toContainText("private")
  await expect(editor.locator(".katex")).toHaveCount(2)

  await ambiguous.click()
  await expect(page.getByLabel("Link candidates")).toContainText("Dup.md")
  await page.getByRole("link", { name: "Absent" }).click()
  await expect(
    page.getByText('Nothing in the vault matches "Absent"'),
  ).toBeVisible()

  await sourceToggle.click()
  await expect(content).toContainText("[Plan](My%20Plan.md)")
  await expect(content).toContainText("%%private%%")
  await content.press("Control+End")
  await page.keyboard.insertText("One edit")
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe(`${source}One edit`)
  await page.getByRole("button", { name: "Live preview", exact: true }).click()
  await expect(content).not.toContainText("%%private%%")

  await editor.getByRole("link", { name: "./inside.txt" }).click()
  await expect(page.getByRole("tab", { name: "inside.txt" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await page.getByRole("tab", { name: "Home.md" }).click()

  await markdownChip.click()
  await expect(page.getByRole("tab", { name: "My Plan.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await page.getByRole("tab", { name: "Home.md" }).click()
  await editor.getByRole("link", { name: "details.txt" }).click()
  await expect(page.getByRole("tab", { name: "details.txt" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

test("a callout of several lines is one box, with its lines joined", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Home.md":
      "Before\n\n> [!abstract] Title\n> line 1\n>\n> - item\n> line 2\n\n> [!tip] Alone\n\n- outside\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const editor = page.locator("[data-code-editor]")
  const lines = editor.locator('.callout[data-callout="abstract"]')
  await expect(lines).toHaveCount(5)
  const boxes = await lines.evaluateAll((elements) =>
    elements.map((element) => {
      const { top, bottom } = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        top,
        bottom,
        borderTop: style.borderTopWidth,
        borderBottom: style.borderBottomWidth,
        radiusTop: style.borderTopLeftRadius,
        radiusBottom: style.borderBottomLeftRadius,
      }
    }),
  )
  for (const [index, box] of boxes.entries()) {
    const first = index === 0
    const last = index === boxes.length - 1
    expect(box.borderTop).toBe(first ? "1px" : "0px")
    expect(box.borderBottom).toBe(last ? "1px" : "0px")
    expect(box.radiusTop).toBe(first ? "8px" : "0px")
    expect(box.radiusBottom).toBe(last ? "8px" : "0px")
    if (!first) expect(box.top).toBeCloseTo(boxes[index - 1]?.bottom ?? 0, 0)
  }

  // The title takes one line, with no blank ones around it.
  const title = await lines.first().locator(".callout-title").boundingBox()
  const top = boxes[0]
  if (!title || !top) throw new Error("The callout has no title")
  expect(top.bottom - top.top - title.height).toBeLessThan(10)

  // A callout of only a title keeps its whole outline.
  const alone = editor.locator('.callout[data-callout="tip"]')
  await expect(alone).toHaveCSS("border-top-width", "1px")
  await expect(alone).toHaveCSS("border-bottom-width", "1px")
})

test("list bullets show inside their line, in and out of a callout", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Home.md":
      "Before\n\n- outside\n  - nested\n- [ ] task\n\n1. numbered\n\n> [!note] Title\n> - inside\n> - [x] done\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const editor = page.locator("[data-code-editor]")
  const items = editor.locator(".cm-obsidian-li")
  await expect(items).toHaveCount(6)
  await expect(editor.locator(".cm-obsidian-bullet")).toHaveCount(3)
  await expect(editor.locator(".cm-obsidian-checkbox")).toHaveCount(2)
  // Where each item's marker and first text are drawn, from its line's edge.
  const drawn = await items.evaluateAll((lines) =>
    lines.map((line) => {
      const edge = line.getBoundingClientRect().left
      const marker = line.querySelector(
        ".cm-obsidian-bullet, .cm-obsidian-checkbox",
      )
      const range = document.createRange()
      range.selectNodeContents(marker?.firstChild ? marker : line)
      const box =
        marker && !marker.firstChild
          ? marker.getBoundingClientRect()
          : range.getBoundingClientRect()
      const bounds = marker?.getBoundingClientRect() ?? box
      return {
        text: line.textContent,
        left: box.left - edge,
        // The glyph stays in the box kept for it, clear of the item's text.
        inBox: box.left >= bounds.left - 1 && box.right <= bounds.right + 1,
      }
    }),
  )
  for (const { text, left, inBox } of drawn) {
    expect(left, text ?? "").toBeGreaterThanOrEqual(0)
    expect(inBox, text ?? "").toBe(true)
  }
})
