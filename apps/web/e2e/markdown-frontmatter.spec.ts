import type { Page } from "@playwright/test"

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

/** Opens a vault of one note, `Home.md`. */
async function openHome(page: Page, text: string) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, "Home.md": text })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const panel = page.getByRole("region", { name: "Properties" })
  await expect(panel).toBeVisible()
  return {
    content: page.locator("[data-code-editor] .cm-content"),
    panel,
    saved: () => readBrowserVault(page, "Home.md"),
  }
}

const crlf = (text: string) => text.replaceAll("\n", "\r\n")

const HEADER = "---\ntitle: Home page\ntags:\n  - one\n---\n"

test("frontmatter shows once, and the keyboard stays in the body", async ({
  page,
}) => {
  const { content, panel, saved } = await openHome(
    page,
    `${HEADER}first\n\n---\n\nlast\n`,
  )
  await expect(panel.getByRole("combobox", { name: "title" })).toHaveValue(
    "Home page",
  )
  await expect(content).toContainText("first")
  await expect(content).not.toContainText("title")

  await content.getByText("first").click()
  for (const key of [
    "Control+Home",
    "ArrowUp",
    "ArrowLeft",
    "Shift+ArrowUp",
    "PageUp",
    "Backspace",
    "Control+Backspace",
    "Alt+ArrowUp",
  ])
    await page.keyboard.press(key)
  await page.keyboard.type("A ")
  await expect.poll(saved).toBe(`${HEADER}A first\n\n---\n\nlast\n`)

  // Everything in the body is selected and deleted; the properties stay.
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Backspace")
  await expect.poll(saved).toBe(HEADER)
  await page.keyboard.press("Control+z")
  await expect.poll(saved).toBe(`${HEADER}A first\n\n---\n\nlast\n`)

  // Copying everything takes the body only.
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Control+c")
  await page.keyboard.press("Control+End")
  await page.keyboard.press("Control+v")
  await expect
    .poll(saved)
    .toBe(`${HEADER}A first\n\n---\n\nlast\nA first\n\n---\n\nlast\n`)
  await page.keyboard.press("Control+z")

  // Deleting the body's first line leaves no blank one, and deleting its only
  // line the line that closes the header.
  await page.keyboard.press("Control+a")
  await page.keyboard.insertText("one\ntwo")
  await page.keyboard.press("Control+Home")
  await page.keyboard.press("Control+Shift+K")
  await expect.poll(saved).toBe(`${HEADER}two`)
  await page.keyboard.press("Control+Shift+K")
  await expect.poll(saved).toBe(HEADER)

  await page.getByRole("button", { name: "Source", exact: true }).click()
  await expect(content).toContainText("title: Home page")
})

test("a property edit and typing in the body leave each other alone in a CRLF note", async ({
  page,
}) => {
  const { content, panel, saved } = await openHome(
    page,
    crlf(`${HEADER}body\n`),
  )
  const title = panel.getByRole("combobox", { name: "title" })
  await title.fill("Renamed")
  await title.press("Enter")
  const renamed = crlf(HEADER.replace("Home page", "Renamed") + "body\n")
  await expect.poll(saved).toBe(renamed)
  await expect(content).not.toContainText("Renamed")

  await content.getByText("body").click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.type("the ")
  await expect.poll(saved).toBe(renamed.replace("body", "the body"))

  // Undo takes back the typing, then the property.
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+z")
  await expect.poll(saved).toBe(crlf(`${HEADER}body\n`))
  await expect(title).toHaveValue("Home page")
})

test("a note of only frontmatter has a line to write on", async ({ page }) => {
  const { content, panel, saved } = await openHome(page, "---\n---")
  await expect(
    panel.getByRole("combobox", { name: "New property name" }),
  ).toBeVisible()
  await expect(content).toHaveText("")
  await content.click()
  const cursor = page.locator(".cm-cursor-primary")
  await expect(cursor).toBeVisible()
  expect((await cursor.boundingBox())?.height).toBeGreaterThan(10)
  await page.keyboard.type("hello")
  await expect.poll(saved).toBe("---\n---\nhello")
  await expect(content).toHaveText("hello")
})

test("frontmatter that cannot be read is shown and fixed in place", async ({
  page,
}) => {
  const { content, panel, saved } = await openHome(
    page,
    "---\ntags: [one\n---\nbody\n",
  )
  await expect(panel.getByRole("alert")).toContainText("could not be read")
  await expect(content).toContainText("tags: [one")

  await content.getByText("tags: [one").click()
  await page.keyboard.press("End")
  await page.keyboard.type("]")
  await expect(panel.getByRole("combobox", { name: "tags" })).toHaveValue("one")
  // It does not vanish under the caret.
  await expect(content).toContainText("tags: [one]")
  await page.keyboard.press("Control+End")
  await expect(content).not.toContainText("tags")
  await expect.poll(saved).toBe("---\ntags: [one]\n---\nbody\n")
})

test("frontmatter changed outside Rocky stays hidden and shows in the panel", async ({
  page,
}) => {
  const { content, panel } = await openHome(page, `${HEADER}body\n`)
  await content.getByText("body").click()
  await seedBrowserVault(page, {
    "Home.md": "---\ntitle: Changed\nstatus: done\n---\nother\n",
  })
  await expect(content).toContainText("other")
  await expect(panel.getByRole("combobox", { name: "status" })).toHaveValue(
    "done",
  )
  await expect(content).not.toContainText("status")

  await seedBrowserVault(page, { "Home.md": "---\nstatus: [\n---\nother\n" })
  await expect(content).toContainText("status: [")
})

test("the first click into the body shows the syntax it lands on", async ({
  page,
}) => {
  const { content } = await openHome(
    page,
    `${HEADER}first\n\nsome **bold** text\n`,
  )
  await expect(content).toContainText("some bold text")
  await content.getByText("bold", { exact: true }).click()
  await expect(content).toContainText("some **bold** text")
})

test("a property edit keeps the comments and the layout of the rest", async ({
  page,
}) => {
  const text = `---
# About
title: "Home page" # shown in the tree
tags:
  - one # first
  - two
status: 'draft'
---
body
`
  const { panel, saved } = await openHome(page, text)
  const tags = panel.getByRole("combobox", { name: "tags" })
  await tags.fill("one, two, three")
  await tags.press("Enter")
  await expect.poll(saved).toBe(text.replace("- two\n", "- two\n  - three\n"))
  await panel.getByRole("button", { name: "Remove title" }).click()
  await expect
    .poll(saved)
    .toBe(
      text
        .replace('title: "Home page" ', "")
        .replace("- two\n", "- two\n  - three\n"),
    )
})

test("frontmatter left with only comments stays hidden, and takes properties", async ({
  page,
}) => {
  const { content, panel, saved } = await openHome(
    page,
    "---\n# About\ntitle: Home # shown\n---\nbody\n",
  )
  await expect(content).toHaveText("body")
  await panel.getByRole("button", { name: "Remove title" }).click()
  const comments = "---\n# About\n# shown\n{}\n---\nbody\n"
  await expect.poll(saved).toBe(comments)
  await expect(panel).toBeVisible()
  await expect(content).toHaveText("body")

  // The same after the note is opened again.
  await page.getByRole("button", { name: "Close Home.md" }).click()
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  await expect(content).toHaveText("body")
  await panel
    .getByRole("combobox", { name: "New property name" })
    .fill("status")
  await page.keyboard.press("Enter")
  await expect
    .poll(saved)
    .toMatch(/^---\n# About\n# shown\nstatus:.*\n---\nbody\n$/)
  await page.getByRole("button", { name: "Source", exact: true }).click()
  await expect(content).toContainText("# About")
})

test("a heading between two rules is shown and edited", async ({ page }) => {
  const text = "---\n# Welcome\n---\nbody\n"
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, "Home.md": text })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const content = page.locator("[data-code-editor] .cm-content")
  await expect(content).toContainText("Welcome")
  await expect(content).not.toContainText("#")
  await content.getByText("Welcome").click()
  await page.keyboard.press("End")
  await page.keyboard.type(" home")
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe(text.replace("Welcome", "Welcome home"))
})

for (const [name, extension, head, eols] of [
  ["Markdown", "md", "---\nstatus: draft\n---", ["\n", "\r\n"]],
  ["Typst", "typ", "/*---\nstatus: draft\n---*/", ["\n"]],
] as const) {
  for (const eol of eols) {
    const lines = (text: string) => text.replaceAll("\n", eol)
    test(`${name}: empty first lines are deleted and a whole line is pasted beside the header (${JSON.stringify(eol)})`, async ({
      page,
    }) => {
      const path = `Home.${extension}`
      await page.goto("/")
      await seedBrowserVault(page, {
        ".rocky/settings.json": ON,
        [path]: lines(`${head}\n\n\nline\n`),
      })
      await openBrowserVault(page)
      await sidebar(page)
        .getByRole("button", { name: "Home", exact: true })
        .click()
      const saved = () => readBrowserVault(page, path)
      const content = page.locator(".cm-content").first()
      await expect(page.getByRole("combobox", { name: "status" })).toBeVisible()
      await content.click()
      for (const key of ["Home", "Shift+K", "Home", "Shift+K", "Home"])
        await page.keyboard.press(`Control+${key}`)
      await expect.poll(saved).toBe(lines(`${head}\nline\n`))

      // With nothing selected, the whole line is copied.
      await page.keyboard.press("Control+c")
      await seedBrowserVault(page, { [path]: lines(head) })
      await expect(content).not.toContainText("line")
      await content.click()
      await page.keyboard.press("Control+v")
      await expect.poll(saved).toMatch(/line\r?\n$/)
      expect(await saved()).toBe(lines(`${head}\nline\n`))
    })
  }
}

test("an empty reserved property can be filled in the panel", async ({
  page,
}) => {
  const { panel, saved } = await openHome(
    page,
    "---\naliases:\nzip: 01234\n---\nbody\n",
  )
  await expect(panel.getByRole("alert")).toHaveCount(0)
  const aliases = panel.getByRole("combobox", { name: "aliases" })
  await aliases.fill("House")
  await aliases.press("Enter")
  await expect
    .poll(saved)
    .toBe("---\naliases:\n- House\nzip: 01234\n---\nbody\n")
})
