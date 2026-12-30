import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  reloadVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })

async function open(page: Page) {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "needle at home\n",
    ".Secret.typ": "needle in secret\n",
    ".drafts/Plan.typ": "needle in the plan\n",
  })
  await openBrowserVault(page)
  await expect(row(page, "Home")).toBeVisible()
}

/** What quick open, the link picker and the search tool find. */
async function expectOffered(page: Page, hidden: boolean) {
  const count = hidden ? 1 : 0
  await row(page, "Home")
    .getByRole("button", { name: "Home", exact: true })
    .click()
  const source = page.getByRole("textbox", { name: "Home source" })
  await expect(source).toBeVisible()

  await page.keyboard.press("Control+o")
  const quickOpen = page.getByRole("dialog", { name: "Quick open" })
  await expect(quickOpen.getByRole("button", { name: /Home/ })).toBeVisible()
  await expect(quickOpen.getByText("Loading")).toHaveCount(0)
  for (const name of [/Secret/, /Plan/])
    await expect(quickOpen.getByRole("button", { name })).toHaveCount(count)
  await page.keyboard.press("Escape")
  await expect(quickOpen).toHaveCount(0)

  await source.focus()
  await page.keyboard.press("Control+k")
  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await expect(picker.getByRole("button", { name: /Home/ })).toBeVisible()
  for (const name of [/Secret/, /Plan/])
    await expect(picker.getByRole("button", { name })).toHaveCount(count)
  await page.keyboard.press("Escape")
  await expect(picker).toHaveCount(0)

  await page.getByRole("tab", { name: "Search", exact: true }).click()
  const tool = page.getByRole("region", { name: "Search", exact: true })
  await tool.getByLabel("Search notes").fill("needle")
  await expect(tool.getByRole("button", { name: /at home/ })).toBeVisible()
  for (const name of [/in secret/, /in the plan/])
    await expect(tool.getByRole("button", { name })).toHaveCount(count)
  await page.getByRole("tab", { name: "Files", exact: true }).click()
}

test("hidden files are shown in the tree and found by search by two choices, both kept", async ({
  page,
}) => {
  await open(page)
  await expect(row(page, ".Secret")).toHaveCount(0)
  await expect(row(page, ".drafts")).toHaveCount(0)
  await expectOffered(page, false)

  await page.keyboard.press("Control+h")
  await expect(row(page, ".Secret")).toBeVisible()
  await row(page, ".drafts").click()
  await expect(row(page, "Plan")).toBeVisible()
  const button = sidebar(page).getByRole("button", {
    name: "Show hidden files",
  })
  await expect(button).toHaveAttribute("aria-pressed", "true")
  await expectOffered(page, false)
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain('"showHiddenFiles": true')
  await reloadVault(page)
  await expect(row(page, ".Secret")).toBeVisible()

  await button.click()
  await expect(row(page, ".Secret")).toHaveCount(0)
  await page.getByRole("button", { name: "Workspace settings" }).click()
  await page
    .getByRole("checkbox", { name: "Include hidden files in search" })
    .check()
  await page.keyboard.press("Escape")
  await expectOffered(page, true)
  await expect(row(page, ".Secret")).toHaveCount(0)
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain('"includeHiddenInSearch": true')
  await reloadVault(page)
  await expectOffered(page, true)
})

test("results already shown follow the setting", async ({ page }) => {
  await open(page)
  await page.getByRole("tab", { name: "Search", exact: true }).click()
  const tool = page.getByRole("region", { name: "Search", exact: true })
  await tool.getByLabel("Search notes").fill("needle")
  await expect(tool.getByRole("button", { name: /at home/ })).toBeVisible()

  await page.getByRole("button", { name: "Workspace settings" }).click()
  await page
    .getByRole("checkbox", { name: "Include hidden files in search" })
    .check()
  await page.keyboard.press("Escape")
  await expect(tool.getByRole("button", { name: /in secret/ })).toBeVisible()
})

test("the shortcut for hidden files can be changed", async ({ page }) => {
  await open(page)
  await page.getByRole("button", { name: "Workspace settings" }).click()
  await page.getByRole("tab", { name: "Shortcuts" }).click()
  const shortcut = page.getByRole("textbox", {
    name: "Show or hide hidden files",
  })
  await expect(shortcut).toHaveValue("Ctrl+H")
  await shortcut.press("Control+Shift+h")
  await expect(shortcut).toHaveValue("Ctrl+Shift+H")
  await page.keyboard.press("Escape")
  // Behind a dialog, also one that is closing, the shortcut does nothing.
  await expect(shortcut).toHaveCount(0)

  await page.keyboard.press("Control+Shift+h")
  await expect(row(page, ".Secret")).toBeVisible()
  await page.keyboard.press("Control+p")
  const command = page.getByRole("button", { name: /Hide hidden files/ })
  await expect(command).toContainText("Ctrl+Shift+H")
  await command.click()
  await expect(row(page, ".Secret")).toHaveCount(0)
})

test("a file that becomes hidden is left for the closest folder shown", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Work/Draft.typ": "draft\n" })
  await openBrowserVault(page)
  await row(page, "Work").click()
  await row(page, "Draft").focus()
  await page.keyboard.press("F2")
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type(".Draft")
  await page.keyboard.press("Enter")
  await expect(row(page, "Draft")).toHaveCount(0)
  await expect(row(page, ".Draft")).toHaveCount(0)
  await expect(row(page, "Work")).toBeFocused()
})
