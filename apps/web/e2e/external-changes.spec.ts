import {
  openBrowserVault,
  readBrowserVault,
  removeBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

function viewButton(page: import("@playwright/test").Page, name: string) {
  return page.getByRole("group", { name: "View" }).getByRole("button", { name })
}

test("an open note takes text changed outside Rocky", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Ideas.typ": "= Ideas\n" })
  await openBrowserVault(page)

  await sidebar(page)
    .getByRole("button", { name: "Ideas", exact: true })
    .click()
  // Frames draw their text as glyph paths, so the source view is where the
  // note's text lives in the DOM.
  await viewButton(page, "Source").click()
  const source = page.getByRole("textbox", { name: "Ideas source" })
  await expect(source).toContainText("= Ideas")

  // Another tool edits the note's file; the watcher carries the change in.
  await seedBrowserVault(page, { "Ideas.typ": "= Changed outside\n" })

  await expect(source).toContainText("= Changed outside")
  expect(await readBrowserVault(page, "Ideas.typ")).toBe("= Changed outside\n")
})

test("a note added outside Rocky shows in the tree", async ({ page }) => {
  await page.goto("/")
  await openBrowserVault(page)

  await seedBrowserVault(page, { "New.typ": "= New\n" })

  await expect(
    sidebar(page).getByRole("button", { name: "New", exact: true }),
  ).toBeVisible()
})

test("a note deleted outside Rocky closes", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Ideas.typ": "= Ideas\n" })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Ideas", exact: true })
    .click()
  const source = page.getByRole("textbox", { name: "Ideas source" })
  await expect(source).toBeVisible()

  await removeBrowserVault(page, "Ideas.typ")

  await expect(
    page.getByRole("article", { name: "Ideas", exact: true }),
  ).toHaveCount(0)
})
