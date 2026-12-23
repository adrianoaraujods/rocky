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

function trashView(page: Page) {
  return page.getByRole("dialog", { name: "Trash" })
}

test("deleted notes, files and folders go to the vault's trash and are restored from it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    "Projects/Rocky.typ": "= Rocky\n",
    "Projects/plan.docx": "%PDF",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const tree = sidebar(page)

  // Deleting the open note keeps the edits made in it, in the trash.
  await tree.getByRole("button", { name: "Rocky", exact: true }).click()
  const note = page.getByRole("article", { name: "Rocky", exact: true })
  await note.getByRole("textbox", { name: "Rocky source" }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Typed before the delete.")
  await tree.getByRole("button", { name: "Delete Rocky" }).click()
  await expect(note).toHaveCount(0)
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toHaveCount(0)
  expect(await readBrowserVault(page, "Projects/Rocky.typ")).toBeNull()
  expect(
    await readBrowserVault(page, ".rocky/trash/Projects/Rocky.typ"),
  ).toContain("Typed before the delete.")

  // A folder goes with everything in it.
  await tree.getByRole("button", { name: "Delete Projects" }).click()
  await expect(tree.getByText("Projects", { exact: true })).toHaveCount(0)
  expect(
    await readBrowserVault(page, ".rocky/trash/Projects (2)/plan.docx"),
  ).toBe("%PDF")

  // The Trash view lists both, by the path each was deleted from.
  await page.getByRole("button", { name: "Trash", exact: true }).click()
  const trash = trashView(page)
  await expect(trash.getByRole("listitem")).toHaveCount(2)
  await expect(trash).toContainText("Projects/Rocky.typ")

  // Restoring puts each back at its original path.
  await trash
    .getByRole("button", { name: "Restore Projects", exact: true })
    .click()
  await trash
    .getByRole("button", { name: "Restore Projects/Rocky.typ", exact: true })
    .click()
  await expect(trash.getByText("The trash is empty.")).toBeVisible()
  await expect(trash.getByText("Restored Projects/Rocky.typ")).toBeVisible()
  await trash.getByRole("button", { name: "Close Trash" }).click()
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toBeVisible()
  // The restored non-note file is still hidden from the web tree (issue #78).
  await expect(tree.getByText("plan.docx", { exact: true })).toHaveCount(0)
  expect(await readBrowserVault(page, "Projects/Rocky.typ")).toContain(
    "Typed before the delete.",
  )
  expect(await readBrowserVault(page, "Projects/plan.docx")).toBe("%PDF")

  // Restoring never overwrites a note made since at the same path.
  await tree.getByRole("button", { name: "Delete Ideas" }).click()
  await tree.getByRole("button", { name: "New note", exact: true }).click()
  const name = tree.getByRole("textbox", { name: "Note name" })
  await name.fill("Ideas")
  await name.press("Enter")
  await page.getByRole("button", { name: "Trash", exact: true }).click()
  await trash.getByRole("button", { name: "Restore Ideas.typ" }).click()
  await expect(trash.getByRole("alert")).toContainText("already exists")
  expect(await readBrowserVault(page, "Ideas.typ")).toBe("")

  // The trash is kept with the vault.
  await page.reload()
  await openBrowserVault(page)
  await expandTree(page)
  await page.getByRole("button", { name: "Trash", exact: true }).click()
  await expect(trash.getByRole("listitem")).toHaveCount(1)
  await expect(trash).toContainText("Ideas.typ")
})
