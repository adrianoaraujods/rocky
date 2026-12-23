import type { Page } from "@playwright/test"

import {
  newFile,
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({
  enabledPlugins: ["markdown", "excalidraw", "spreadsheet"],
})

async function open(page: Page, files: Record<string, string> = {}) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, ...files })
  // The server's journeys open the drawer in the helper.
  if (
    !process.env.ROCKY_SERVER_E2E_VAULT &&
    (page.viewportSize()?.width ?? 0) <= 640
  )
    await page.getByRole("button", { name: "Open sidebar" }).click()
  await openBrowserVault(page)
  return sidebar(page)
}

test("New file makes every type the vault has on, and follows the plugins", async ({
  page,
}) => {
  const tree = await open(page, { "Work/Deep/Plan.md": "# Plan\n" })
  await expect(
    tree.getByRole("button", { name: /^(New|Create) / }),
  ).toHaveCount(2)
  await tree.getByRole("button", { name: "New file" }).click()
  const items = page.getByRole("menuitem")
  await expect(items).toHaveText([
    "Typst note",
    "Markdown note",
    "Drawing",
    "Spreadsheet",
  ])
  await page.keyboard.press("Escape")

  await newFile(page, "Drawing")
  const field = tree.getByRole("textbox", { name: "Drawing name" })
  await expect(field).toBeFocused()
  await page.keyboard.type("Sketch")
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("tab", { name: "Sketch.excalidraw" }),
  ).toBeVisible()
  await expect
    .poll(() => readBrowserVault(page, "Sketch.excalidraw"))
    .toContain('"type": "excalidraw"')

  // A right click on a closed folder: it opens to show the field.
  await rowAction(page, "Work", "Spreadsheet")
  await expect(tree.getByRole("treeitem", { name: "Deep" })).toBeVisible()
  await page.keyboard.type("Budget")
  await page.keyboard.press("Enter")
  await expect
    .poll(async () => (await readBrowserVault(page, "Work/Budget.xlsx")) ?? "")
    .toMatch(/^PK/)

  // Turning a plugin off takes its type away.
  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("tab", { name: "Plugins" }).click()
  await settings.getByRole("switch", { name: /Drawing/ }).click()
  await page.keyboard.press("Escape")
  await expect(settings).toHaveCount(0)
  await tree.getByRole("button", { name: "New file" }).click()
  await expect(items).toHaveText(["Typst note", "Markdown note", "Spreadsheet"])
})

test("a file is made from the keyboard alone, and Escape changes nothing", async ({
  page,
}) => {
  const tree = await open(page, { "Work/Plan.md": "# Plan\n" })
  const button = tree.getByRole("button", { name: "New file" })
  await tree.getByRole("treeitem", { name: "Work" }).focus()
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("ArrowDown")

  await button.focus()
  await page.keyboard.press("Enter")
  const menu = page.getByRole("menu", { name: "New file" })
  await expect(menu.getByRole("menuitem").first()).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(button).toBeFocused()

  await page.keyboard.press("Enter")
  await expect(menu.getByRole("menuitem").first()).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  const field = tree.getByRole("textbox", { name: "Markdown note name" })
  await expect(field).toBeFocused()
  await page.keyboard.type("Never")
  await page.keyboard.press("Escape")
  await expect(field).toHaveCount(0)
  await expect(button).toBeFocused()

  // The row's own menu, and back to the row.
  const work = tree.getByRole("treeitem", { name: "Work" })
  await work.focus()
  await page.keyboard.press("Shift+F10")
  const rowMenu = page.getByRole("menu", { name: "Work" })
  await expect(rowMenu).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(rowMenu.getByRole("menuitem").first()).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(work).toBeFocused()

  // An empty name is the free one the field suggests, in the selected folder.
  await button.focus()
  await page.keyboard.press("Enter")
  await expect(menu.getByRole("menuitem").first()).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(field).toHaveAttribute("placeholder", "Untitled")
  await page.keyboard.press("Enter")
  await expect.poll(() => readBrowserVault(page, "Work/Untitled.md")).toBe("")
  expect(await readBrowserVault(page, "Work/Never.md")).toBeNull()
  await expect(page.locator(".cm-content:focus")).toBeVisible({
    timeout: 60_000,
  })
})

test.describe("with a finger, at a phone's width", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("New file works from the drawer", async ({ page }) => {
    const tree = await open(page, { "Work/Plan.md": "# Plan\n" })
    const work = tree.getByRole("treeitem", { name: "Work", exact: true })
    await expect(work).toBeVisible()
    await work.tap()
    await tree.getByRole("button", { name: "New file" }).tap()
    const items = page.getByRole("menuitem")
    await expect(items).toHaveCount(4)
    await page.getByRole("menuitem", { name: "Markdown note" }).tap()
    const field = tree.getByRole("textbox", { name: "Markdown note name" })
    await expect(field).toBeFocused()
    await field.fill("Pocket")
    await field.press("Enter")
    await expect.poll(() => readBrowserVault(page, "Work/Pocket.md")).toBe("")
  })
})
