import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { boxOf, holdTab } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("a note and its source side by side show each other's newest text", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Plan.typ": "= Plan\n\nFirst\n" })
  await openBrowserVault(page)
  const inTree = sidebar(page).getByRole("button", {
    name: "Plan",
    exact: true,
  })
  await inTree.click()
  const note = page.getByRole("textbox", { name: "Plan source" })
  await expect(note).toBeVisible()

  await page.keyboard.press("Control+p")
  await page.getByRole("button", { name: /Open note as source/ }).click()
  const source = page.locator("[data-code-editor] .cm-content")
  await expect(source).toContainText("First")
  const panel = await boxOf(page.getByRole("region", { name: "Panel 1" }))
  await holdTab(page, page.getByRole("tab", { name: "Plan.typ" }), {
    x: panel.x + panel.width - 20,
    y: panel.y + panel.height / 2,
  })
  await page.mouse.up()
  await expect(page.getByRole("region", { name: "Panel 2" })).toBeVisible()
  // Rendered blocks hold no text to look for.
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Source", exact: true })
    .click()
  await expect(note).toContainText("First")

  // Typed in the source, and the note opened from the tree right after.
  await source.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.type("from the source")
  await inTree.click()
  await expect(note).toContainText("from the source")

  // Typed in the note before the source has its text.
  await note.click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.type("// top")
  await page.keyboard.press("Enter")
  await source.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.type(", and more")

  const text = "// top\n= Plan\n\nFirst\nfrom the source, and more"
  await expect.poll(() => readBrowserVault(page, "Plan.typ")).toBe(text)
  for (const editor of [note, source]) {
    await expect(editor).toContainText("// top")
    await expect(editor).toContainText("from the source, and more")
  }
})
