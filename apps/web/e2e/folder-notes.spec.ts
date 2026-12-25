import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** Types `name` into the open name field and confirms it with Enter. */
async function enterName(page: Page, field: string, name: string) {
  const input = sidebar(page).getByRole("textbox", { name: field })
  await input.fill(name)
  await input.press("Enter")
}

/** Shows the open note as plain source, so its whole text is in the page. */
async function showSource(page: Page) {
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Source" })
    .click()
}

test("a folder opens its folder note, and the pair is renamed together", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Rocky.typ": "= Rocky\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // The folder note is the folder's own page, not one of its children.
  await tree.getByRole("button", { name: "Projects", exact: true }).click()
  const note = page.getByRole("article", { name: "Projects", exact: true })
  await expect(note).toBeVisible()
  await showSource(page)
  await expect(
    note.getByRole("textbox", { name: "Projects source" }),
  ).toContainText("All projects")
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toBeVisible()

  // Renaming the folder renames its note, and the open note follows.
  await tree.getByRole("button", { name: "Rename Projects" }).click()
  await enterName(page, "New name for Projects", "Work")
  await expect(
    page.getByRole("article", { name: "Work", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Work", exact: true }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Work/Work.typ")).toBe("= All projects\n")
  expect(await readBrowserVault(page, "Work/Projects.typ")).toBeNull()
  expect(await readBrowserVault(page, "Projects/Projects.typ")).toBeNull()
})

test("a child of a plain note turns it into a folder note", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    "Home.typ": '#link("/Ideas.typ")[Ideas]\n',
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // Edits to the parent reach it before it moves.
  await tree.getByRole("button", { name: "Ideas", exact: true }).click()
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })
  await ideas.getByRole("textbox", { name: "Ideas source" }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Typed before the move.")

  await rowAction(page, "Ideas", "New note inside")
  await enterName(page, "Note name", "Garden")
  await expect(
    page.getByRole("article", { name: "Garden", exact: true }),
  ).toBeVisible()

  // The already-open parent tab follows the move to Ideas/Ideas.typ.
  await page.getByRole("tab", { name: "Ideas", exact: true }).click()
  await showSource(page)
  await expect(
    page
      .getByRole("article", { name: "Ideas", exact: true })
      .getByRole("textbox", { name: "Ideas source" }),
  ).toContainText("Typed before the move.")

  expect(await readBrowserVault(page, "Ideas/Garden.typ")).toBe("")
  expect(await readBrowserVault(page, "Ideas.typ")).toBeNull()
  expect(await readBrowserVault(page, "Ideas/Ideas.typ")).toContain(
    "Typed before the move.",
  )

  // A link by its old path follows it.
  expect(await readBrowserVault(page, "Home.typ")).toBe(
    '#link("Ideas")[Ideas]\n',
  )

  // Ideas is now a folder whose note opens from it, with Garden inside.
  await tree.getByRole("button", { name: "Ideas", exact: true }).click()
  await showSource(page)
  await expect(
    page
      .getByRole("article", { name: "Ideas", exact: true })
      .getByRole("textbox", { name: "Ideas source" }),
  ).toContainText("Typed before the move.")
  await expect(
    tree.getByRole("button", { name: "Garden", exact: true }),
  ).toBeVisible()
})

test("a closed folder opens with its folder note, which the tree marks", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Rocky.typ": "= Rocky\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  const rocky = tree.getByRole("treeitem", { name: "Rocky", exact: true })

  // The chevron only folds; the name opens the note.
  await expect(rocky).toHaveCount(0)
  await tree.getByRole("button", { name: "Open folder Projects" }).click()
  await expect(rocky).toBeVisible()
  await tree.getByRole("button", { name: "Close folder Projects" }).click()
  await expect(rocky).toHaveCount(0)
  await expect(page.getByRole("article", { name: "Projects" })).toHaveCount(0)

  await tree.getByRole("button", { name: "Projects", exact: true }).click()
  await expect(
    page.getByRole("article", { name: "Projects", exact: true }),
  ).toBeVisible()
  await expect(rocky).toBeVisible()
  await expect(
    tree.getByRole("treeitem", { name: "Projects", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
})
