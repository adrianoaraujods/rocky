import type { Locator, Page } from "@playwright/test"

import {
  newFile,
  openBrowserVault,
  readBrowserVault,
  removeBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// An open note is drawn again when a file it shows changes, however it does.

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const enabled = (...plugins: string[]) => ({
  ".rocky/settings.json": JSON.stringify({ enabledPlugins: plugins }),
})

const square = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="${color}"/></svg>\n`

const bibliography = (title: string) =>
  `@book{key, title = {${title}}, author = {Ana Lima}, year = {2020}}\n`

const openFile = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()

const splitPanel = (page: Page) =>
  page.getByRole("button", { name: "Split panel" }).click()

const note = (page: Page, name: string) =>
  page.getByRole("article", { name, exact: true })

const frames = (article: Locator) =>
  article.getByRole("figure", { name: "Rendered Typst" })

const errors = (article: Locator) => article.locator(".cm-lint-marker-error")

/** Opens the Typst note Home, and waits for its frames and no error. */
async function openHome(page: Page, count = 1): Promise<Locator> {
  await openBrowserVault(page)
  await openFile(page, "Home")
  const home = note(page, "Home")
  await expect(frames(home)).toHaveCount(count, { timeout: 60_000 })
  await expect(errors(home)).toHaveCount(0)
  return home
}

/** Opens Home, which cannot be drawn while a file it reads is missing. */
async function openBrokenHome(page: Page): Promise<Locator> {
  await openBrowserVault(page)
  await openFile(page, "Home")
  const home = note(page, "Home")
  await expect(errors(home)).not.toHaveCount(0, { timeout: 60_000 })
  return home
}

async function expectDrawn(home: Locator) {
  await expect(errors(home)).toHaveCount(0)
  await expect(frames(home)).toHaveCount(1)
}

test("every kind of file a Typst note reads redraws it when another program changes it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": [
      '#csv("data/table.csv").flatten().join(" ")',
      '#json("/data/values.json").name',
      '#import "Library.typ": greet\n#greet("you")',
      '#image("logo.svg")',
      '@key #bibliography("refs.bib")',
      // Named in no way that the text alone tells.
      '#for name in ("one", "two") { read("data/" + name + ".txt") }',
    ].join("\n\n"),
    "data/table.csv": "a,b\n",
    "data/values.json": '{ "name": "First" }',
    "Library.typ": "#let greet(name) = [Hello, #name!]\n",
    "logo.svg": square("red"),
    "refs.bib": bibliography("Before"),
    "data/one.txt": "one",
    "data/two.txt": "two",
  })
  const home = await openHome(page, 6)
  const drawn = () =>
    frames(home).evaluateAll((all) => all.map((frame) => frame.innerHTML))

  const changes: [string, string][] = [
    ["data/table.csv", "a,b,c\n"],
    ["data/values.json", '{ "name": "Second" }'],
    ["Library.typ", "#let greet(name) = [Goodbye, #name!]\n"],
    ["logo.svg", square("blue")],
    ["refs.bib", bibliography("After all")],
    ["data/two.txt", "three"],
  ]
  for (const [index, [path, text]] of changes.entries()) {
    const before = (await drawn())[index]
    await seedBrowserVault(page, { [path]: text })
    await expect
      .poll(async () => (await drawn())[index], { message: path })
      .not.toBe(before)
    await expect(errors(home)).toHaveCount(0)
  }
})

test("a JSON file edited in its text tab redraws the note that reads it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ...enabled("code"),
    "Home.typ": '#json("Data.json").name\n',
    "Data.json": '{ "name": "First" }\n',
  })
  const home = await openHome(page)
  const before = await frames(home).innerHTML()

  await splitPanel(page)
  await openFile(page, "Data.json")
  await page
    .locator("[data-code-editor] .cm-content")
    .fill('{ "name": "Second" }\n')

  await expect.poll(() => frames(home).innerHTML()).not.toBe(before)
})

test("a CSV file edited as a spreadsheet redraws the notes that read it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ...enabled("spreadsheet"),
    "Home.typ": '#csv("Data.csv").flatten().join(" ")\n',
    "Data.csv": "a,b\nc,d\n",
  })
  const home = await openHome(page)
  const before = await frames(home).innerHTML()

  await splitPanel(page)
  await openFile(page, "Data.csv")
  const canvas = page
    .frameLocator('iframe[title="Spreadsheet (Univer)"]')
    .locator("[id^=univer-sheet-main-canvas]")
  await canvas.waitFor()
  await canvas.click({ position: { x: 90, y: 32 } })
  await page.keyboard.type("777")
  await page.keyboard.press("Enter")

  await expect.poll(() => readBrowserVault(page, "Data.csv")).toContain("777")
  await expect.poll(() => frames(home).innerHTML()).not.toBe(before)
})

test("a note is redrawn beside its source too", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#include "Part.typ"\n',
    "Part.typ": "Before the edit.\n",
  })
  const home = await openHome(page)
  await home.getByRole("button", { name: "Side by side" }).click()
  await expect(frames(home)).toHaveCount(1)
  const before = await frames(home).innerHTML()

  await seedBrowserVault(page, { "Part.typ": "After the edit.\n" })

  await expect.poll(() => frames(home).innerHTML()).not.toBe(before)
})

test("a missing file redraws the note once another program makes it, and once it is gone again", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#csv("data/table.csv").flatten().join(" ")\n',
  })
  const home = await openBrokenHome(page)

  await seedBrowserVault(page, { "data/table.csv": "a,b\n" })
  await expectDrawn(home)

  await removeBrowserVault(page, "data/table.csv")
  await expect(errors(home)).not.toHaveCount(0)
})

test("a file made, trashed, restored and renamed in Rocky redraws the note that names it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#include "Parts/Part.typ"\n',
    "Other.typ": "Another note.\n",
    "Parts/Keep.typ": "Kept.\n",
  })
  const home = await openBrokenHome(page)
  await splitPanel(page)

  // Made: empty, so there is no error and nothing to draw.
  await sidebar(page)
    .getByRole("button", { name: "Parts", exact: true })
    .click()
  await newFile(page, "Typst note")
  const field = sidebar(page).getByRole("textbox", { name: "Typst note name" })
  await field.fill("Part")
  await field.press("Enter")
  await expect(errors(home)).toHaveCount(0)

  // The folder it is in goes to the trash, and comes back.
  await rowAction(page, "Parts", "Delete")
  await expect(errors(home)).not.toHaveCount(0)
  await page.getByRole("button", { name: "Trash", exact: true }).click()
  await page.getByRole("button", { name: "Restore Parts", exact: true }).click()
  await page.getByRole("button", { name: "Close Trash" }).click()
  await expect(errors(home)).toHaveCount(0)

  // Another file takes its name.
  await rowAction(page, "Part", "Delete")
  await expect(errors(home)).not.toHaveCount(0)
  await rowAction(page, "Keep", "Rename")
  const rename = sidebar(page).getByRole("textbox")
  await rename.fill("Part")
  await rename.press("Enter")
  await expectDrawn(home)
})

test("a Markdown note shows a picture and a note again as they change", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ...enabled("image", "code", "markdown"),
    "Home.md": "![[logo.svg]]\n\n![[Part]]\n\n![[Later.svg]]\n",
    "logo.svg": square("red"),
    "Part.md": "Before the edit.\n",
  })
  await openBrowserVault(page)
  await openFile(page, "Home")
  const picture = page.locator(".rocky-markdown-embed img")
  await expect(picture).toHaveCount(1)
  const embedded = page.locator(".rocky-embedded-note")
  await expect(embedded).toContainText("Before the edit.")
  const shown = await picture.getAttribute("src")

  await seedBrowserVault(page, { "logo.svg": square("blue") })
  await expect.poll(() => picture.getAttribute("src")).not.toBe(shown)

  await seedBrowserVault(page, { "Later.svg": square("green") })
  await expect(picture).toHaveCount(2)

  // Edited in Rocky, beside it.
  await splitPanel(page)
  await openFile(page, "Part")
  await page
    .getByRole("tabpanel", { name: "Part.md" })
    .locator(".cm-content")
    .fill("After the edit.\n")
  await expect(embedded).toContainText("After the edit.")
})
