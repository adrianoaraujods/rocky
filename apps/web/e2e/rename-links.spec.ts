import type { Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** Types `name` into the open name field and confirms it with Enter. */
async function enterName(page: Page, field: string, name: string) {
  const input = sidebar(page).getByRole("textbox", { name: field })
  await input.fill(name)
  await input.press("Enter")
}

test("renaming a linked note previews the link rewrites and updates them", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#link("Ideas")[to ideas]\n',
    "Ideas.typ": "= Ideas\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // Renaming a note other notes link to asks whether to update the links.
  await tree.getByRole("button", { name: "Rename Ideas" }).click()
  await enterName(page, "New name for Ideas", "Thoughts")
  const dialog = page.getByRole("dialog", { name: "Update links?" })
  await expect(dialog).toContainText("Ideas → Thoughts", { timeout: 60_000 })

  // Updating the links renames the note and rewrites the link to it.
  await dialog
    .getByRole("button", { name: "Update links", exact: true })
    .click()
  await expect(
    tree.getByRole("button", { name: "Thoughts", exact: true }),
  ).toBeVisible()

  // The link in Home now points at the renamed note.
  await tree.getByRole("button", { name: "Home", exact: true }).click()
  const home = page.getByRole("article", { name: "Home", exact: true })
  await expect(
    home.getByRole("link", { name: "Thoughts", exact: true }),
  ).toHaveAttribute("data-link-state", "resolved", { timeout: 60_000 })
})

test("a note stays under a parent that is renamed", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Trip.typ": "/*---\nparents: [Rome]\n---*/\n= Trip\n",
    "Rome.typ": "= Rome\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  const trips = tree.getByRole("button", { name: "Trip", exact: true })

  await tree.getByRole("button", { name: "Expand all" }).click()
  await expect(trips).toHaveCount(2)
  await tree.getByRole("button", { name: "Rename Rome" }).click()
  await enterName(page, "New name for Rome", "Rome, 2024")
  const dialog = page.getByRole("dialog", { name: "Update links?" })
  await expect(dialog).toContainText("Trip: Rome → Rome, 2024", {
    timeout: 60_000,
  })
  await dialog
    .getByRole("button", { name: "Update links", exact: true })
    .click()

  await expect(
    tree.getByRole("button", { name: "Rome, 2024", exact: true }),
  ).toBeVisible()
  await expect(trips).toHaveCount(2)
})
