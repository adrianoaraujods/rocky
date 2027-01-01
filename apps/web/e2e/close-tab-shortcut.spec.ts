import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { file, frame, pressCell, sheetXml } from "./spreadsheet.ts"

// The pages of the plugins and the engine take a while to load.
test.setTimeout(120_000)

/**
 * Ctrl+W is a shortcut of the desktop app only: a browser keeps it. Here a
 * plugin of the vault gives the same command another key.
 */
const KEY = "ControlOrMeta+Shift+y"
const closer = {
  id: "closer",
  name: "Closer",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["web"],
  tier: "declarative",
  permissions: [],
  contributes: {
    documentTypes: [],
    commands: [{ id: "closer.close", title: "Close it", runs: "close-tab" }],
    keybindings: [{ command: "closer.close", key: "Mod+Shift+Y" }],
  },
}

const DRAWING = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "rocky",
  elements: [],
  appState: {},
  files: {},
})

async function open(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      allowThirdPartyPlugins: true,
      enabledPlugins: [
        "code",
        "markdown",
        "excalidraw",
        "spreadsheet",
        "closer",
      ],
    }),
    ".rocky/plugins/closer/rocky-plugin.json": JSON.stringify(closer),
    ...files,
  })
  await openBrowserVault(page)
}

const mainTabs = (page: Page) => page.getByRole("main").getByRole("tab")

test("the shortcut closes the tab from the editor, saved", async ({ page }) => {
  await open(page, { "Plan.md": "text\n" })
  await file(page, "Plan").click()
  await page.locator(".cm-content").click()
  await page.keyboard.press("ControlOrMeta+Home")
  await page.keyboard.type("typed ")
  await page.keyboard.press(KEY)
  await expect(mainTabs(page)).toHaveText(["New tab"])
  expect(await readBrowserVault(page, "Plan.md")).toBe("typed text\n")
  await expect(mainTabs(page)).toBeFocused()
  await page.keyboard.press(KEY)
  await expect(sidebar(page)).toBeVisible()
  await expect(mainTabs(page)).toHaveText(["New tab"])
})

test("the shortcut closes a drawing that has the focus, saved", async ({
  page,
}) => {
  await open(page, { "Sketch.excalidraw": DRAWING, "Plan.md": "text\n" })
  await file(page, "Plan").click()
  // Kept, so that the drawing does not take its place.
  await mainTabs(page).dblclick()
  await file(page, "Sketch").click()
  const canvas = page
    .frameLocator('iframe[title="Drawing (Excalidraw)"]')
    .locator("canvas.interactive")
  await canvas.waitFor({ timeout: 60_000 })
  // Gives the drawing the focus.
  await canvas.click()
  await page.keyboard.press("r")
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the drawing has no canvas")
  // Clear of the tool's property panel, which opens on the left.
  await page.mouse.move(box.x + 500, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x + 620, box.y + 260, { steps: 8 })
  await page.mouse.up()
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
    "IFRAME",
  )
  await page.keyboard.press(KEY)
  await expect(mainTabs(page)).toHaveText(["Plan.md"])
  expect(await readBrowserVault(page, "Sketch.excalidraw")).toContain(
    '"rectangle"',
  )
  // The keyboard is back in the app.
  await expect(mainTabs(page)).toBeFocused()
})

test("the shortcut closes a spreadsheet while a cell is typed in, saved", async ({
  page,
}) => {
  await open(page, { "Plan.md": "text\n" })
  await page.getByRole("button", { name: "New file" }).click()
  await page.getByRole("menuitem", { name: "Spreadsheet" }).click()
  await page.getByRole("textbox", { name: "Spreadsheet name" }).fill("Sums")
  await page.keyboard.press("Enter")
  await pressCell(page, 0, 0)
  await expect(
    frame(page).locator("[id^=univer-sheet-main-canvas]"),
  ).toBeVisible()
  await page.keyboard.type("4275")
  await page.keyboard.press(KEY)
  await expect(mainTabs(page)).toHaveText(["New tab"])
  expect(await sheetXml(page, "Sums.xlsx")).toContain("<v>4275</v>")
})
