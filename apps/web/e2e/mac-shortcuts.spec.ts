// On macOS shortcuts are pressed with Cmd alone: Ctrl with a letter edits text.
import type { Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { ON, file, frame, pressCell } from "./spreadsheet.ts"

// The pages of the plugins and the engine take a while to load.
test.setTimeout(120_000)

test.beforeEach(async ({ page }) => {
  // In the pages of the plugins too.
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "platform", {
      get: () => "MacIntel",
    }),
  )
})

const picker = (page: Page) =>
  page.getByRole("dialog", { name: "Link to a file" })

async function open(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, ...files })
  await openBrowserVault(page)
}

test("the app hears Cmd, not Ctrl, and shows it", async ({ page }) => {
  await open(page, { "Ideas.typ": "ideas\n" })
  await page.keyboard.press("Control+b")
  await expect(
    page.getByRole("button", { name: "Collapse sidebar" }),
  ).toHaveAttribute("title", "Collapse sidebar (Cmd+B)")
  await page.keyboard.press("Meta+b")
  await expect(
    page.getByRole("button", { name: "Expand sidebar" }),
  ).toBeVisible()
})

test("a spreadsheet links a cell with Cmd+K, not Ctrl+K", async ({ page }) => {
  await open(page, { "Plan.xlsx": "", "Ideas.typ": "ideas" })
  await file(page, "Plan.xlsx").click()
  await expect(frame(page).locator("canvas").first()).toBeVisible()
  await pressCell(page, 1, 1)
  await page.keyboard.press("Control+k")
  await page.keyboard.press("ArrowDown")
  await expect(picker(page)).toHaveCount(0)
  await page.keyboard.press("Meta+k")
  await expect(picker(page)).toBeVisible()
})

test("a spreadsheet has the user's own key for links with Cmd", async ({
  page,
}) => {
  await open(page, {
    ".rocky/settings.json": JSON.stringify({
      ...JSON.parse(ON),
      shortcuts: { "insert-link": "Mod+J" },
    }),
    "Plan.xlsx": "",
    "Ideas.typ": "ideas",
  })
  await file(page, "Plan.xlsx").click()
  await expect(frame(page).locator("canvas").first()).toBeVisible()
  await pressCell(page, 1, 1)
  await page.keyboard.press("Control+j")
  await page.keyboard.press("ArrowDown")
  await expect(picker(page)).toHaveCount(0)
  await page.keyboard.press("Meta+j")
  await expect(picker(page)).toBeVisible()
})

test("a text in a drawing gets a link with Cmd+K, not Ctrl+K", async ({
  page,
}) => {
  await open(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["code", "excalidraw"],
    }),
    "Sketch.excalidraw": JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "rocky",
      elements: [],
      appState: {},
      files: {},
    }),
    "Ideas.typ": "ideas",
  })
  await file(page, "Sketch").click()
  const drawing = page.frameLocator('iframe[title="Drawing (Excalidraw)"]')
  const canvas = drawing.locator("canvas.interactive")
  await canvas.waitFor({ timeout: 60_000 })
  await canvas.dblclick({ position: { x: 500, y: 250 } })
  const editor = drawing.locator("textarea.excalidraw-wysiwyg")
  await expect(editor).toBeFocused()
  await page.keyboard.type("one")
  await page.keyboard.press("Control+k")
  await expect(editor).toBeFocused()
  await expect(picker(page)).toHaveCount(0)
  await page.keyboard.press("Meta+k")
  await expect(picker(page)).toBeVisible()
})
