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

  // The title keeps its height with the cursor on it.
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
