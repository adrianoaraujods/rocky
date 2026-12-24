import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const open = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()

async function rename(page: Page, from: string, to: string) {
  await sidebar(page)
    .getByRole("button", { name: `Rename ${from}` })
    .click()
  const field = sidebar(page).getByRole("textbox", {
    name: `New name for ${from}`,
  })
  await field.fill(to)
  await field.press("Enter")
}

const updateLinks = (page: Page) =>
  page
    .getByRole("dialog", { name: "Update links?" })
    .getByRole("button", { name: "Update links", exact: true })
    .click({ timeout: 60_000 })

const onDisk = (page: Page, path: string) =>
  expect.poll(() => readBrowserVault(page, path))

for (const [kind, path, text, linked] of [
  ["Markdown", "Home.md", "See [[Ideas]] now", "See [[Thoughts.typ]] now"],
  [
    "Typst",
    "Home.typ",
    'See #link("Ideas")[it] now',
    'See #link("Thoughts")[it] now',
  ],
]) {
  test(`a link updated in an open ${kind} note stays updated as it is edited`, async ({
    page,
  }) => {
    await page.goto("/")
    await seedBrowserVault(page, {
      ".rocky/settings.json": JSON.stringify({
        enabledPlugins: ["image", "code", "markdown"],
      }),
      [path]: text,
      "Ideas.typ": "= Ideas\n",
    })
    await openBrowserVault(page)
    await open(page, "Home")
    await page
      .getByRole("group", { name: "View" })
      .getByRole("button", { name: "Source" })
      .click()
    const editor = page.locator(".cm-content").first()
    await editor.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.type(" one")
    await onDisk(page, path).toBe(`${text} one`)

    await rename(page, "Ideas", "Thoughts")
    await updateLinks(page)
    await expect(editor).toContainText("Thoughts")
    await editor.focus()
    // The cursor is where it was.
    await page.keyboard.type(" two")
    await onDisk(page, path).toBe(`${linked} one two`)

    // Undo takes back what was typed, and leaves the link.
    while ((await editor.textContent())?.includes("one"))
      await page.keyboard.press("Control+z")
    await onDisk(page, path).toBe(linked)
  })
}

test("a spreadsheet goes on in its new place when its folder is renamed", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "spreadsheet"],
    }),
    "Work/2024/Data.csv": "name,qty\nTea,3\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  await open(page, "Data.csv")
  await typeIntoACell(page, "one")
  await onDisk(page, "Work/2024/Data.csv").toContain("one")

  await rename(page, "Work", "Jobs")
  await onDisk(page, "Jobs/2024/Data.csv").toContain("one")
  await typeIntoACell(page, "two")
  await onDisk(page, "Jobs/2024/Data.csv").toContain("two")
  expect(await readBrowserVault(page, "Work/2024/Data.csv")).toBeNull()
})

test("an open spreadsheet shows what another program writes, and not its own saves", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "spreadsheet"],
    }),
    "Data.csv": "name,qty\nTea,3\n",
  })
  await openBrowserVault(page)
  await open(page, "Data.csv")
  await typeIntoACell(page, "one")
  await onDisk(page, "Data.csv").toContain("one")
  const frame = await page.locator("iframe").elementHandle()
  // Longer than the watcher takes to look at the vault again.
  await page.waitForTimeout(5000)
  expect(await frame?.evaluate((element) => element.isConnected)).toBe(true)

  await seedBrowserVault(page, { "Data.csv": "name,qty\nCoffee,12\nMilk,7\n" })
  await expect
    .poll(() => frame?.evaluate((element) => element.isConnected), {
      timeout: 30_000,
    })
    .toBe(false)
  await typeIntoACell(page, "two")
  await onDisk(page, "Data.csv").toContain("two")
  expect(await readBrowserVault(page, "Data.csv")).toContain("Milk,7")
})

/** Types `text` in one of the first cells of the sheet. */
async function typeIntoACell(page: Page, text: string) {
  const canvas = page.frameLocator("iframe").locator("canvas").first()
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the sheet has no canvas")
  await page.mouse.click(box.x + 120, box.y + 70)
  await page.keyboard.type(text)
  await page.keyboard.press("Enter")
}
