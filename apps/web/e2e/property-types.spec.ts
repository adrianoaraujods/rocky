import { devices, type Locator, type Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const SETTINGS = JSON.stringify({ enabledPlugins: ["markdown", "excalidraw"] })
const TYPES = ".rocky/properties.json"

const openNote = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()
const region = (page: Page) => page.getByRole("region", { name: "Properties" })
const options = (panel: Page | Locator, key: string) =>
  panel.getByRole("button", { name: `Options for ${key}`, exact: true })
const calendar = (panel: Page | Locator, key: string) =>
  panel.getByRole("button", { name: `Pick a date for ${key}`, exact: true })
const type = (page: Page, name: string) =>
  page.getByRole("menuitemradio", { name, exact: true })

test("a type chosen in one note holds in the others, and only its file changes", async ({
  page,
}) => {
  const files = {
    ".rocky/settings.json": SETTINGS,
    ".obsidian/types.json": '{"types":{"rating":"text"}}',
    "One.md": "---\ncode:   2026-12-30 # kept\nrating: 5\n---\nOne\n",
    "Two.typ": "/*---\ncode: 'soon'\ndone: false\n---*/\nTwo\n",
  }
  await page.goto("/")
  await seedBrowserVault(page, files)
  await openBrowserVault(page)
  await openNote(page, "One")
  const panel = region(page)
  // As many text as dates.
  await expect(calendar(panel, "code")).toHaveCount(0)
  await options(panel, "code").click({ button: "right" })
  await expect(type(page, "Automatic (Text)")).toBeChecked()
  await type(page, "Date").click()
  await expect(calendar(panel, "code")).toBeVisible()
  await expect(options(panel, "code")).toBeFocused()
  await options(panel, "rating").click()
  await expect(type(page, "Automatic (Text)")).toBeChecked()
  await page.keyboard.press("Escape")

  await openNote(page, "Two")
  await expect(panel.getByText("this note has “soon” in it")).toBeVisible()
  await expect(calendar(panel, "code")).toHaveCount(0)
  // The keyboard opens the menu too.
  await options(panel, "code").press("Enter")
  await expect(type(page, "Date")).toBeChecked()
  await type(page, "Text").click()
  await expect(panel.getByText("this note has")).toHaveCount(0)

  await openNote(page, "One")
  await expect(calendar(panel, "code")).toHaveCount(0)
  await expect
    .poll(async () => JSON.parse((await readBrowserVault(page, TYPES)) || "{}"))
    .toEqual({ types: { code: "text" } })
  for (const [path, text] of Object.entries(files))
    expect(await readBrowserVault(page, path)).toBe(text)

  // Edited, it is still text; and the type is there after a restart.
  const code = panel.getByRole("combobox", { name: "code", exact: true })
  await code.fill("2026-12-31")
  await code.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "One.md"))
    .toBe(files["One.md"].replace("2026-12-30", "2026-12-31"))
  await expect(calendar(panel, "code")).toHaveCount(0)
})

test("a new property has its key's field at once, and Remove takes it from this note", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": SETTINGS,
    "One.md": "---\ndone: true\n---\n",
    "Two.md": "---\nmood: calm\n---\n",
  })
  await openBrowserVault(page)
  await openNote(page, "Two")
  const panel = region(page)
  await panel.getByLabel("New property name").fill("done")
  const value = panel.getByRole("checkbox", { name: "New property value" })
  await expect(value).not.toBeChecked()
  await panel.getByRole("button", { name: "Add property" }).click()
  const done = panel.getByRole("checkbox", { name: "done" })
  await done.check()
  await expect
    .poll(() => readBrowserVault(page, "Two.md"))
    .toBe("---\nmood: calm\ndone: true\n---\n")

  await options(panel, "mood").click()
  await page.getByRole("menuitem", { name: "Remove" }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(done).toBeFocused()
  await expect
    .poll(() => readBrowserVault(page, "Two.md"))
    .toBe("---\ndone: true\n---\n")
  expect(await readBrowserVault(page, "One.md")).toBe("---\ndone: true\n---\n")
})

test("a drawing's properties have the vault's types too", async ({ page }) => {
  const drawing = {
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    properties: { due: "2026-12-30", tags: ["trip"] },
    elements: [],
    appState: {},
    files: {},
  }
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": SETTINGS,
    [TYPES]: '{"types":{"due":"text"}}',
    "Plan.excalidraw": JSON.stringify(drawing),
  })
  await openBrowserVault(page)
  await openNote(page, "Plan")
  const frame = page.frameLocator('iframe[title="Drawing (Excalidraw)"]')
  await expect(frame.locator("canvas.interactive")).toBeVisible()
  await frame.getByTestId("main-menu-trigger").click()
  await frame.getByRole("button", { name: "Properties" }).click()
  const panel = page.getByRole("dialog", { name: "Drawing properties" })
  await expect(options(panel, "due")).toBeVisible()
  await expect(calendar(panel, "due")).toHaveCount(0)
  await options(panel, "due").click()
  await type(page, "Automatic (Date)").click()
  await expect(calendar(panel, "due")).toBeVisible()
  await options(panel, "tags").click()
  await expect(type(page, "Automatic (Reserved)")).toBeChecked()
  await expect(type(page, "Text")).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(panel).toBeVisible()
})

test.describe("with a finger", () => {
  const { deviceScaleFactor, isMobile, hasTouch, userAgent, viewport } =
    devices["Pixel 7"]
  test.use({ deviceScaleFactor, isMobile, hasTouch, userAgent, viewport })
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Firefox has no touch emulation",
  )

  test("a tap on the icon opens the menu", async ({ page }) => {
    await page.goto("/")
    await seedBrowserVault(page, {
      ".rocky/settings.json": SETTINGS,
      "One.md": "---\ncode: 2026-12-30\nmood: calm\n---\n",
    })
    // The server's journeys open the drawer in the helper.
    if (!process.env.ROCKY_SERVER_E2E_VAULT)
      await page.getByRole("button", { name: "Open sidebar" }).tap()
    await openBrowserVault(page)
    await sidebar(page).getByRole("button", { name: "One", exact: true }).tap()
    await expect(page.locator('[data-drawer="left"]')).toBeHidden()
    const panel = region(page)
    await expect(calendar(panel, "code")).toBeVisible()
    await options(panel, "code").tap()
    await type(page, "Text").tap()
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(calendar(panel, "code")).toHaveCount(0)
  })
})
