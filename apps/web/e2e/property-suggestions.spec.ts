import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const SETTINGS = JSON.stringify({ enabledPlugins: ["markdown"] })

async function start(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": SETTINGS, ...files })
  await openBrowserVault(page)
}
const openNote = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()
const field = (page: Page, name: string) =>
  page
    .getByRole("region", { name: "Properties" })
    .getByRole("combobox", { name, exact: true })
const options = (page: Page) => page.getByRole("option")

test("a value saved in one note is suggested in another, with the keyboard alone", async ({
  page,
}) => {
  await start(page, {
    "One.md": "---\nstatus: draft\n---\n",
    "Two.typ": "/*---\nmood: calm\n---*/\n",
  })
  await openNote(page, "One")
  await field(page, "status").fill("in review")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "One.md"))
    .toContain("status: in review")

  await openNote(page, "Two")
  // The focus comes with Tab, from the value before it.
  await field(page, "mood").click()
  await expect(options(page)).toHaveCount(0)
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  await expect(field(page, "New property name")).toBeFocused()
  await expect(options(page).first()).toHaveText("status")
  await page.keyboard.type("AT")
  await expect(options(page)).toHaveText(["status"])
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Tab")
  await expect(field(page, "New property value")).toBeFocused()
  await expect(options(page)).toHaveText(["in review"])
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(options(page)).toHaveCount(0)
  await expect(field(page, "New property name")).toHaveValue("status")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Two.typ"))
    .toBe("/*---\nmood: calm\nstatus: in review\n---*/\n")
})

test("a click picks an item for a list, at the caret, and adds to it", async ({
  page,
}) => {
  await start(page, {
    "One.md": "---\ntags: [garden, 'Rome, Italy', work]\n---\n",
    "Two.md": "---\ntags: [home, work]\n---\n",
  })
  await openNote(page, "Two")
  const tags = field(page, "tags")
  await tags.click()
  await expect(options(page)).toHaveText(["Rome, Italy", "garden"])
  await page.getByRole("option", { name: "Rome, Italy" }).click()
  await expect(tags).toBeFocused()
  await expect(tags).toHaveValue("home, work, Rome, Italy")
  await page.keyboard.press("Home")
  await page.keyboard.type("gar, ")
  for (let at = 0; at < 2; at++) await page.keyboard.press("ArrowLeft")
  await page.getByRole("option", { name: "garden" }).click()
  await expect
    .poll(() => readBrowserVault(page, "Two.md"))
    .toBe('---\ntags: [garden, home, work, "Rome, Italy"]\n---\n')
})
