import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { boxOf } from "./tab-drag.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const SETTINGS = JSON.stringify({ enabledPlugins: ["markdown"] })
const FILE = ".rocky/properties.json"

const openNote = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()
const region = (page: Page) => page.getByRole("region", { name: "Properties" })
const options = (panel: Locator, key: string) =>
  panel.getByRole("button", { name: `Options for ${key}`, exact: true })
const line = (panel: Locator, count: number) =>
  panel.getByRole("button", { name: `${count} hidden`, exact: true })
const item = (page: Page, name: string) =>
  page.getByRole("menuitem", { name, exact: true })

async function open(page: Page, files: Record<string, string>, name: string) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": SETTINGS, ...files })
  await openBrowserVault(page)
  await openNote(page, name)
  return region(page)
}

test("a property hidden in one note is hidden in the others, and no note changes", async ({
  page,
}) => {
  const files = {
    "One.md": "---\ncode:   5 # kept\ntags: [a]\n---\nOne\n",
    "Two.typ": "/*---\ncode: 'soon'\nmood: calm\ntags: []\n---*/\nTwo\n",
  }
  const panel = await open(page, files, "One")
  await options(panel, "code").click()
  await item(page, "Hide property").click()
  await expect(options(panel, "code")).toBeHidden()
  await expect(options(panel, "tags")).toBeFocused()
  await options(panel, "tags").press("Enter")
  await item(page, "Hide empty property").click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(options(panel, "tags")).toBeVisible()

  await openNote(page, "Two")
  await expect(line(panel, 2)).toBeVisible()
  await expect(options(panel, "mood")).toBeVisible()
  await expect(options(panel, "code")).toBeHidden()
  await expect(options(panel, "tags")).toBeHidden()
  // With all of them hidden there is only the line.
  await options(panel, "mood").click()
  await item(page, "Hide property").click()
  await expect(line(panel, 3)).toBeFocused()
  await expect(panel.locator("input:visible")).toHaveCount(0)
  await expect(panel.locator("button:visible")).toHaveCount(1)

  // The keyboard shows them in their places, until the note is left.
  await page.keyboard.press("Enter")
  await expect(options(panel, "code")).toBeVisible()
  await expect(panel.locator('[data-property="code"]')).toHaveCSS(
    "opacity",
    "0.6",
  )
  await openNote(page, "One")
  await expect(options(panel, "tags")).toBeVisible()
  await openNote(page, "Two")
  await expect(line(panel, 3)).toBeVisible()
  await expect(options(panel, "code")).toBeHidden()
  await line(panel, 3).click()
  await options(panel, "mood").click()
  await item(page, "Show property").click()
  await expect(line(panel, 2)).toBeVisible()

  await expect
    .poll(async () => JSON.parse((await readBrowserVault(page, FILE)) || "{}"))
    .toEqual({ hidden: { code: "always", tags: "empty" } })
  for (const [path, text] of Object.entries(files))
    expect(await readBrowserVault(page, path)).toBe(text)
})

test("an emptied property goes when it is left, without taking the click", async ({
  page,
}) => {
  const panel = await open(
    page,
    {
      [FILE]: '{ "hidden": { "due": "empty", "code": "always" } }',
      "One.md": "---\ndue: soon\ncode: 5\n---\nOne\n",
    },
    "One",
  )
  await expect(line(panel, 1)).toBeVisible()
  await panel.getByRole("combobox", { name: "due", exact: true }).fill("")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "One.md"))
    .toContain('due: ""\ncode: 5\n')
  await expect(options(panel, "due")).toBeVisible()
  // The line moves up as the row and the new property's fields go.
  const { x, y, width, height } = await boxOf(line(panel, 1))
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.up()
  await expect(line(panel, 2)).toHaveAttribute("aria-expanded", "true")
  await expect(options(panel, "code")).toBeVisible()
})

test("a property dragged past hidden ones lands where the line shows", async ({
  page,
}) => {
  const panel = await open(
    page,
    {
      [FILE]: '{ "hidden": { "b": "always", "d": "always" } }',
      "One.md": "---\na: 1\nb: 2\nc: 3\nd: 4\n---\nOne\n",
    },
    "One",
  )
  await expect(line(panel, 2)).toBeVisible()
  const from = await boxOf(options(panel, "a"))
  const to = await boxOf(panel.locator('[data-property="c"]'))
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 20, to.y + to.height - 3, { steps: 6 })
  await expect(panel.locator("[data-property-landing]")).toBeVisible()
  await page.mouse.up()
  await expect
    .poll(() => readBrowserVault(page, "One.md"))
    .toBe("---\nb: 2\nc: 3\nd: 4\na: 1\n---\nOne\n")
})
