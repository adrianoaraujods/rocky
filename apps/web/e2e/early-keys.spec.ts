// Keys pressed before a list of files has the focus, or its files.
import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { beforeNextFrame, holdFileList } from "./held.ts"
import { ON, cellAt, file, pressCell } from "./spreadsheet.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const SETTINGS = JSON.stringify({ ...JSON.parse(ON), doubleBracket: true })
const FILES = {
  ".rocky/settings.json": SETTINGS,
  "Aside.typ": "Aside\n",
  "Ideas.typ": "Some ideas\n",
}

const picker = (page: Page) =>
  page.getByRole("dialog", { name: "Link to a file" })
const filter = (page: Page) => picker(page).getByLabel("Filter files")

async function openNote(page: Page, text: string) {
  await page.goto("/")
  await seedBrowserVault(page, { ...FILES, "Home.typ": text })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("ControlOrMeta+End")
  return source
}

test("Enter pressed before the files are there links to the match once they are", async ({
  page,
}) => {
  await openNote(page, "Home: ")
  const letGo = await holdFileList(page)
  await page.keyboard.press("Control+k")
  await page.keyboard.type("idea")
  await page.keyboard.press("Enter")
  await expect(picker(page).getByText("Loading files…")).toBeVisible()
  await letGo()
  await expect(picker(page)).toHaveCount(0)
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Ideas")[Ideas]')
})

test("typing on after that Enter takes it back, and so does Escape", async ({
  page,
}) => {
  const source = await openNote(page, "Home: ")
  const letGo = await holdFileList(page)
  await page.keyboard.press("Control+k")
  await page.keyboard.type("ide")
  await page.keyboard.press("Enter")
  await page.keyboard.press("Escape")
  await expect(picker(page)).toHaveCount(0)
  await expect(source).toBeFocused()

  await page.keyboard.press("Control+k")
  await page.keyboard.type("ide")
  await page.keyboard.press("Enter")
  await page.keyboard.type("a")
  await letGo()
  await expect(
    picker(page).getByRole("button", { name: /Ideas/ }),
  ).toBeVisible()
  await expect(filter(page)).toHaveValue("idea")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toMatch(/^Home: #link\("Ideas"\)\[Ideas\]\s*$/)
})

test("quick open takes an Enter pressed before the notes are there", async ({
  page,
}) => {
  await openNote(page, "Home")
  const letGo = await holdFileList(page)
  await page.keyboard.press("Control+o")
  await page.keyboard.type("idea")
  await page.keyboard.press("Enter")
  await expect(page.getByText("Loading notes…")).toBeVisible()
  await letGo()
  await expect(
    page.getByRole("article", { name: "Ideas", exact: true }),
  ).toBeVisible({ timeout: 60_000 })
})

test("the keys right after [[ in a note go to the picker", async ({ page }) => {
  const source = await openNote(page, "Home: ")
  await beforeNextFrame(page, async () => {
    await page.keyboard.type("[[idea")
    await expect(filter(page)).toHaveValue("idea")
    await page.keyboard.press("Escape")
  })
  await expect(picker(page)).toHaveCount(0)
  await expect(source).toBeFocused()
  await page.keyboard.type("on")
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toMatch(/^Home: \[on\]?\s*$/)
})

test("the keys right after [[ in a property go to the picker", async ({
  page,
}) => {
  await openNote(page, "/*---\nup: a\n---*/\nText\n")
  const properties = page.getByRole("region", { name: "Properties" })
  for (const name of ["up", "New property value"]) {
    const field = properties.getByRole("textbox", { name, exact: true })
    await field.focus()
    await page.keyboard.press("End")
    await beforeNextFrame(page, async () => {
      await page.keyboard.type("; [[")
      await page.keyboard.press("Escape")
    })
    await expect(picker(page)).toHaveCount(0)
    await expect(field).toHaveValue(/; \[\[$/)
    await expect(field).toBeFocused()

    await page.keyboard.press("Backspace")
    await beforeNextFrame(page, async () => {
      await page.keyboard.type("[idea")
      await page.keyboard.press("Enter")
    })
    await expect(field).toHaveValue(/; \[\[Ideas\]\]$/)
    await expect(field).toBeFocused()
  }
})

/** In the page: done once a dialog has opened, however briefly, and closed. */
function openedAndClosed() {
  return new Promise<void>((resolve) => {
    let hasOpened = false
    const observer = new MutationObserver(() => {
      const isOpen = document.querySelector("[role=dialog]") !== null
      if (hasOpened && !isOpen) {
        observer.disconnect()
        resolve()
      }
      hasOpened ||= isOpen
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
}

test("the keys right after [[ and Ctrl+K in a cell go to the picker", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { ...FILES, "Plan.csv": "Milk,2\nTea,3\n" })
  await openBrowserVault(page)
  await file(page, "Plan.csv").click()
  await cellAt(page, 0, 0)
  const sheet = page.locator('iframe[title="Spreadsheet (Univer)"]')

  await pressCell(page, 0, 0)
  await page.keyboard.type("[[idea")
  await expect(filter(page)).toHaveValue("idea")
  await page.keyboard.press("Escape")
  await expect(picker(page)).toHaveCount(0)
  await expect(sheet).toBeFocused()

  await page.keyboard.type("[[idxe")
  for (const key of ["ArrowLeft", "Backspace", "Enter"])
    await page.keyboard.press(key)
  await expect
    .poll(() => readBrowserVault(page, "Plan.csv"))
    .toBe("[[Ideas]],2\nTea,3\n")

  await expect(sheet).toBeFocused()
  await page.keyboard.press("ArrowDown")
  const opened = page.evaluate(openedAndClosed)
  await page.keyboard.press("Control+k")
  await page.keyboard.press("Escape")
  await opened
  await expect(sheet).toBeFocused()
  await page.keyboard.press("Control+k")
  await page.keyboard.type("idea")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Plan.csv"))
    .toBe("[[Ideas]],2\n[[Ideas|Tea]],3\n")
})
