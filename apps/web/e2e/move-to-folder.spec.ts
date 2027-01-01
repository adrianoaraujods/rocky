import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Move file to… in a file's menu. The first compile loads the engine's WASM
// and fonts.
test.setTimeout(120_000)

async function start(page: Page) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({ enabledPlugins: ["markdown"] }),
    "Home.typ": '#link("Work/Ideas")[to ideas]\n',
    "Plan.md": "The plan\n",
    "Shelf/Old/Plan.md": "The old plan\n",
    "Work/Ideas.typ": "= Ideas\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
}

const row = (page: Page, path: string) =>
  sidebar(page).locator(`[data-path="${path}"]`)
const folders = (page: Page, name: string) =>
  page.getByRole("dialog", { name: `Move ${name} to…` })

test("a file moves to the folder picked, and the links to it follow", async ({
  page,
}) => {
  await start(page)
  await rowAction(page, "Ideas", "Move file to…")
  const dialog = folders(page, "Ideas")
  await expect(dialog.getByRole("textbox")).toBeFocused()
  await expect(dialog.getByRole("listitem")).toHaveCount(3)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(dialog.locator("[aria-current=true]")).toContainText("Shelf/Old")
  await page.keyboard.press("Enter")

  const links = page.getByRole("dialog", { name: "Update links?" })
  await expect(links).toContainText("Home: Work/Ideas → Ideas")
  // Nothing has moved until the links are settled.
  expect(await readBrowserVault(page, "Work/Ideas.typ")).toBe("= Ideas\n")
  await links.getByRole("button", { name: "Update links", exact: true }).click()

  await expect(row(page, "Shelf/Old/Ideas.typ")).toBeVisible()
  await expect(row(page, "Work/Ideas.typ")).toHaveCount(0)
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toBe('#link("Ideas")[to ideas]\n')
})

test("a name taken in the folder is reported, and nothing moves", async ({
  page,
}) => {
  await start(page)
  await row(page, "Plan.md").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Move file to…" }).click()
  await expect(folders(page, "Plan").getByRole("textbox")).toBeFocused()
  await page.keyboard.type("old")
  await page.keyboard.press("Enter")

  await expect(sidebar(page).getByRole("alert")).toContainText(
    /Plan\.md could not be moved: .*Shelf\/Old\/Plan\.md.* exists/,
  )
  expect(await readBrowserVault(page, "Plan.md")).toBe("The plan\n")
  expect(await readBrowserVault(page, "Shelf/Old/Plan.md")).toBe(
    "The old plan\n",
  )
})

test("the open file is moved by a command, with what was just typed", async ({
  page,
}) => {
  await start(page)
  await row(page, "Plan.md").click()
  const text = page.locator(".cm-content")
  await text.click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.type("Typed. ")

  const ask = async () => {
    await page.keyboard.press("Control+p")
    await page.keyboard.type("Move the open file")
    await page.keyboard.press("Enter")
    await expect(folders(page, "Plan").getByRole("textbox")).toBeFocused()
  }
  await ask()
  await page.keyboard.press("Escape")
  await expect(folders(page, "Plan")).toHaveCount(0)
  await expect(text).toBeFocused()

  await ask()
  await page.keyboard.type("work")
  await page.keyboard.press("Enter")
  await expect(row(page, "Work/Plan.md")).toBeVisible()
  await expect
    .poll(() => readBrowserVault(page, "Work/Plan.md"))
    .toBe("Typed. The plan\n")
  // Its tab goes on with the file in its new place.
  await text.click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.type("More. ")
  await expect
    .poll(() => readBrowserVault(page, "Work/Plan.md"))
    .toBe("More. Typed. The plan\n")
  expect(await readBrowserVault(page, "Plan.md")).toBeNull()
})
