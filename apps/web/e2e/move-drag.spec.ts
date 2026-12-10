import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** The tree row of the entry at `path`: what a drag picks up or drops on. */
function row(page: Page, path: string) {
  return sidebar(page).locator(`[data-path="${path}"]`)
}

test("a note dragged onto a folder moves it, and its open tab follows", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Work/Ideas.typ": "= Ideas\n",
    "Shelf/Shelf.typ": "= Shelf\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // Editing the open note before the drag: its edits must reach the file
  // before the file moves.
  await tree.getByRole("button", { name: "Ideas", exact: true }).click()
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })
  await ideas.getByRole("textbox", { name: "Ideas source" }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Typed before the move.")

  // Dragging the note onto a folder moves it there. The move is asynchronous,
  // so the vault is polled until the file has landed.
  await row(page, "Work/Ideas.typ").dragTo(row(page, "Shelf"))
  await expect
    .poll(() => readBrowserVault(page, "Shelf/Ideas.typ"))
    .toContain("Typed before the move.")
  await expect.poll(() => readBrowserVault(page, "Work/Ideas.typ")).toBeNull()
  // The open tab follows the note to its new place.
  await expect(
    page.getByRole("article", { name: "Ideas", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()

  await page.reload()
  await openBrowserVault(page)
  expect(await readBrowserVault(page, "Shelf/Ideas.typ")).toContain(
    "Typed before the move.",
  )
})

test("a folder dragged onto a folder moves the pair, folder note and all", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Rocky.typ": "= Rocky\n",
    "Shelf/Shelf.typ": "= Shelf\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // Dragging the folder onto another folder moves the folder and its folder
  // note together, pair and all. The move is asynchronous, so the vault is
  // polled until the pair has landed.
  await row(page, "Projects").dragTo(row(page, "Shelf"))
  await expect
    .poll(() => readBrowserVault(page, "Shelf/Projects/Projects.typ"))
    .toBe("= All projects\n")
  await expect
    .poll(() => readBrowserVault(page, "Shelf/Projects/Rocky.typ"))
    .toBe("= Rocky\n")
  await expect
    .poll(() => readBrowserVault(page, "Projects/Projects.typ"))
    .toBeNull()
  await expect
    .poll(() => readBrowserVault(page, "Projects/Rocky.typ"))
    .toBeNull()
  await expect(
    tree.getByRole("button", { name: "Projects", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toBeVisible()

  // The folder's own note opens from its new place, with its text.
  await tree.getByRole("button", { name: "Projects", exact: true }).click()
  const note = page.getByRole("article", { name: "Projects", exact: true })
  await expect(note).toBeVisible()
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Source" })
    .click()
  await expect(
    note.getByRole("textbox", { name: "Projects source" }),
  ).toContainText("All projects")
})
