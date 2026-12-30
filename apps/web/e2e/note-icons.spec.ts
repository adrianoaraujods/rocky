import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({
  enabledPlugins: ["image", "code", "markdown", "excalidraw"],
})

const drawing = (icon: string) =>
  JSON.stringify(
    {
      type: "excalidraw",
      version: 2,
      source: "https://excalidraw.com",
      properties: { icon },
      elements: [],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    },
    null,
    2,
  )

async function start(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, ...files })
  await openBrowserVault(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const textIcon = (place: Locator) => place.locator("[data-text-icon]")
const icon = (place: Locator, name: string) => place.locator(`.lucide-${name}`)

const FORMATS = [
  {
    name: "Typst",
    path: "Home.typ",
    title: "Home",
    noteWith: (value: string) => `/*---\nicon: ${value}\n---*/\nplans\n`,
  },
  {
    name: "Markdown",
    path: "Home.md",
    title: "Home.md",
    noteWith: (value: string) => `---\nicon: ${value}\n---\nplans\n`,
  },
]

for (const { name, path, title, noteWith } of FORMATS) {
  test(`${name}: a note's icon shows in each place, and changes in all of them at once`, async ({
    page,
  }) => {
    await start(page, {
      [path]: noteWith("Hello World"),
      "Other.md": "---\nicon: 📚\n---\n[[Home]]\n",
    })
    await expect(textIcon(row(page, "Home"))).toHaveText("HW")
    await expect(textIcon(row(page, "Other"))).toHaveText("📚")
    await sidebar(page)
      .getByRole("button", { name: "Home", exact: true })
      .click()
    const tab = page.getByRole("tab", { name: title, exact: true })
    await expect(textIcon(tab)).toHaveText("HW")
    await page.getByRole("tab", { name: "Backlinks" }).click()
    const backlink = page
      .getByRole("region", { name: "Backlinks" })
      .getByRole("button", { name: /^Other/ })
    await expect(textIcon(backlink)).toHaveText("📚")
    await page.getByRole("tab", { name: "Search" }).click()
    await page.getByRole("searchbox", { name: "Search notes" }).fill("plans")
    const result = page
      .getByRole("region", { name: "Search" })
      .getByRole("button", { name: /^Home/ })
    await expect(textIcon(result)).toHaveText("HW")

    const panel = page.getByRole("region", { name: "Properties" })
    const field = panel.getByRole("combobox", { name: "icon" })
    await field.click()
    // What is there filters nothing until it is changed.
    await expect(page.getByRole("option", { name: "📚" })).toBeVisible()
    await field.fill("book-op")
    const option = page.getByRole("option", { name: "book-open", exact: true })
    await expect(icon(option, "book-open")).toBeVisible()
    await option.click()

    for (const place of [tab, result])
      await expect(icon(place, "book-open")).toBeVisible()
    await expect
      .poll(() => readBrowserVault(page, path))
      .toBe(noteWith("book-open"))
    await page.getByRole("tab", { name: "Files" }).click()
    await expect(icon(row(page, "Home"), "book-open")).toBeVisible()
    await page.keyboard.press("Control+o")
    const entry = page
      .getByRole("dialog", { name: "Quick open" })
      .getByRole("button", { name: /^Home/ })
    await expect(icon(entry, "book-open")).toBeVisible()
  })
}

test("a drawing's icon changes in the tree and its tab, and Escape puts the suggestions away first", async ({
  page,
}) => {
  await start(page, { "Plan.excalidraw": drawing("map") })
  await expect(icon(row(page, "Plan"), "map")).toBeVisible()
  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()
  const frame = page.frameLocator('iframe[title="Drawing (Excalidraw)"]')
  await expect(frame.locator("canvas.interactive")).toBeVisible()
  await frame.getByTestId("main-menu-trigger").click()
  await frame.getByRole("button", { name: "Properties" }).click()
  const panel = page.getByRole("dialog", { name: "Drawing properties" })
  const field = panel.getByRole("combobox", { name: "icon" })
  await field.click()
  const list = page.getByRole("listbox")
  await expect(list).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(list).toBeHidden()
  await expect(panel).toBeVisible()
  await expect(field).toHaveValue("map")

  await field.fill("x")
  await page.keyboard.press("Enter")
  await expect(textIcon(row(page, "Plan"))).toHaveText("x")
  await expect(
    textIcon(page.getByRole("tab", { name: "Plan.excalidraw" })),
  ).toHaveText("x")
  expect(await readBrowserVault(page, "Plan.excalidraw")).toContain(
    '"icon": "x"',
  )
})

test("rows stay lined up, whatever their icons are", async ({ page }) => {
  const icons = [
    "book-open",
    "W",
    "WW",
    "ab",
    "日本",
    "👨‍👩‍👧‍👦",
    "🇧🇷🇵🇹",
    "﷽﷽",
    "''",
  ]
  await start(
    page,
    Object.fromEntries(
      icons.map((value, at) => [`Note ${at}.md`, `---\nicon: ${value}\n---\n`]),
    ),
  )
  await expect(textIcon(row(page, "Note 1"))).toHaveText("W")
  await expect(icon(row(page, "Note 0"), "book-open")).toBeVisible()
  const places = await Promise.all(
    icons.map(async (_, at) => {
      const outer = await row(page, `Note ${at}`).boundingBox()
      const name = await sidebar(page)
        .getByText(`Note ${at}`, { exact: true })
        .boundingBox()
      return { left: name?.x, height: outer?.height }
    }),
  )
  expect(new Set(places.map(({ left }) => left)).size).toBe(1)
  expect(new Set(places.map(({ height }) => height)).size).toBe(1)
})
