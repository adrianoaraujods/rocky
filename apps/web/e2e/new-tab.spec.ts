import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  reloadVault,
  seedBrowserVault,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { file, frame, pressCell } from "./spreadsheet.ts"

// The pages of the plugins and the engine take a while to load.
test.setTimeout(120_000)

/**
 * Ctrl+T is a shortcut of the desktop app only: a browser keeps it. Here a
 * plugin of the vault gives the same command another key.
 */
const KEY = "ControlOrMeta+Shift+y"
const opener = {
  id: "opener",
  name: "Opener",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["web"],
  tier: "declarative",
  permissions: [],
  contributes: {
    documentTypes: [],
    commands: [{ id: "opener.open", title: "Open it", runs: "new-tab" }],
    keybindings: [{ command: "opener.open", key: "Mod+Shift+Y" }],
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
        "opener",
      ],
    }),
    ".rocky/plugins/opener/rocky-plugin.json": JSON.stringify(opener),
    ...files,
  })
  await openBrowserVault(page)
}

const mainTabs = (page: Page) => page.getByRole("main").getByRole("tab")
const newTabButton = (page: Page) =>
  page.getByRole("main").getByRole("button", { name: "New tab", exact: true })

async function boxOf(element: Locator) {
  const box = await element.boundingBox()
  if (!box) throw new Error("not on screen")
  return box
}

test("the shortcut opens New tabs from the editor, and they come back", async ({
  page,
}) => {
  await open(page, { "Plan.md": "text\n", "Other.md": "other\n" })
  await file(page, "Plan").click()
  await page.locator(".cm-content").click()
  await page.keyboard.press("ControlOrMeta+Home")
  await page.keyboard.type("typed ")
  await page.keyboard.press(KEY)
  await expect(mainTabs(page)).toHaveText(["Plan.md", "New tab"])
  await expect(mainTabs(page).nth(1)).toBeFocused()
  expect(await readBrowserVault(page, "Plan.md")).toBe("typed text\n")
  await page.keyboard.press(KEY)
  await expect(mainTabs(page)).toHaveText(["Plan.md", "New tab", "New tab"])
  await expect(mainTabs(page).nth(2)).toBeFocused()

  await expect
    .poll(
      async () =>
        (await readBrowserVault(page, ".rocky/layout.json"))?.split("new-tab")
          .length,
    )
    .toBe(3)
  await reloadVault(page)
  await expect(mainTabs(page)).toHaveText(["Plan.md", "New tab", "New tab"])

  await file(page, "Other").click()
  await expect(mainTabs(page)).toHaveText(["Plan.md", "New tab", "Other.md"])
})

test("the shortcut opens a New tab from a drawing", async ({ page }) => {
  await open(page, { "Sketch.excalidraw": DRAWING })
  await file(page, "Sketch").click()
  const canvas = page
    .frameLocator('iframe[title="Drawing (Excalidraw)"]')
    .locator("canvas.interactive")
  await canvas.waitFor({ timeout: 60_000 })
  await canvas.click()
  await page.keyboard.press(KEY)
  await expect(mainTabs(page)).toHaveText([/Sketch/, "New tab"])
  await expect(mainTabs(page).nth(1)).toBeFocused()
})

test("the shortcut opens a New tab from a spreadsheet", async ({ page }) => {
  await open(page, { "Data.csv": "1,2\n" })
  await file(page, "Data.csv").click()
  await pressCell(page, 0, 0)
  await expect(
    frame(page).locator("[id^=univer-sheet-main-canvas]"),
  ).toBeVisible()
  await page.keyboard.press(KEY)
  await expect(mainTabs(page)).toHaveText([/Data/, "New tab"])
  await expect(mainTabs(page).nth(1)).toBeFocused()
})

test("the button stays after the last tab, also in a crowded row", async ({
  page,
}) => {
  await open(page, { "Plan.md": "text\n" })
  const gap = async () => {
    const last = await boxOf(mainTabs(page).last())
    const button = await boxOf(newTabButton(page))
    return button.x - last.x - last.width
  }
  expect(await gap()).toBeGreaterThanOrEqual(0)
  expect(await gap()).toBeLessThan(16)
  for (let count = 2; count <= 12; count++) {
    await newTabButton(page).click()
    await expect(mainTabs(page)).toHaveCount(count)
  }
  const row = page.getByRole("main").locator("[data-strip]")
  await expect(
    row.getByRole("button", { name: "Scroll tabs left" }),
  ).toBeVisible()
  await expect(mainTabs(page).last()).toBeInViewport({ ratio: 1 })
  const strip = await boxOf(row)
  const button = await boxOf(newTabButton(page))
  expect(button.x + button.width).toBeLessThanOrEqual(strip.x + strip.width)
  for (let count = 11; count >= 1; count--) {
    await page.keyboard.press("Delete")
    await expect(mainTabs(page)).toHaveCount(count)
  }
  await expect(
    row.getByRole("button", { name: "Scroll tabs left" }),
  ).toHaveCount(0)
})
