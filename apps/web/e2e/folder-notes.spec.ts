import type { Locator, Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  removeBrowserVault,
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
  await expandTree(page)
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

/** The button that is the name of the row `name`. */
const nameOf = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true })

const rowOf = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })

async function boxOf(target: Locator) {
  const box = await target.boundingBox()
  if (!box) throw new Error("The element has no box")
  return box
}

const UNDERLINED = /underline/

test("the underlined name opens the folder note, and the rest of the row the folder", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Rocky.typ": "= Rocky\n",
    "Plain/Garden.typ": "= Garden\n",
  })
  await openBrowserVault(page)
  const name = nameOf(page, "Projects")
  const row = rowOf(page, "Projects")
  const rocky = rowOf(page, "Rocky")
  const article = page.getByRole("article", { name: "Projects", exact: true })

  await expect(name).toHaveCSS("text-decoration-line", UNDERLINED)
  await expect(name).toHaveCSS("cursor", "pointer")
  await expect(row).toHaveCSS("cursor", "default")

  // The empty space of the row, then its icon.
  const { height, width } = await boxOf(row)
  await row.click({ position: { x: width / 2, y: height / 2 } })
  await expect(rocky).toBeVisible()
  await row.click({ position: { x: 32, y: height / 2 } })
  await expect(rocky).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "Projects" })).toHaveCount(0)

  // The name leaves the folder closed, then open.
  await name.click()
  await expect(article).toBeVisible()
  await expect(row).toHaveAttribute("aria-selected", "true")
  await expect(name).toHaveCSS("text-decoration-line", UNDERLINED)
  await expect(rocky).toHaveCount(0)
  await row.click({ position: { x: 32, y: height / 2 } })
  await expect(rocky).toBeVisible()
  await name.click()
  await expect(rocky).toBeVisible()

  // Without a folder note, the name is like the rest of the row.
  const plain = nameOf(page, "Plain")
  await expect(plain).toHaveCSS("text-decoration-line", "none")
  await expect(plain).toHaveCSS("cursor", "default")
  await plain.click()
  await expect(rowOf(page, "Garden")).toBeVisible()
  await expect(nameOf(page, "Garden")).toHaveCSS("text-decoration-line", "none")
})

test("a name is underlined for as long as the folder has a folder note", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Work/Draft.typ": "= Draft\n" })
  await openBrowserVault(page)
  await expandTree(page)
  const work = nameOf(page, "Work")
  await expect(work).toHaveCSS("text-decoration-line", "none")

  // A note renamed to its folder's name becomes the folder note.
  await rowAction(page, "Draft", "Rename…")
  await enterName(page, "New name for Draft", "Work")
  await expect(work).toHaveCSS("text-decoration-line", UNDERLINED)

  // So does a new one, after another program deleted that.
  await removeBrowserVault(page, "Work/Work.typ")
  await expect(work).toHaveCSS("text-decoration-line", "none")
  await rowOf(page, "Work").click({ button: "right" })
  await page
    .getByRole("menu", { name: "Work", exact: true })
    .getByRole("menuitem", { name: /^Typst note/ })
    .click()
  await enterName(page, "Typst note name", "Work")
  await expect(work).toHaveCSS("text-decoration-line", UNDERLINED)
})

test("a drag that starts on the name of a folder note moves the folder", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Projects/Projects.typ": "= All projects\n",
    "Shelf/Shelf.typ": "= Shelf\n",
  })
  await openBrowserVault(page)

  await nameOf(page, "Projects").dragTo(nameOf(page, "Shelf"))

  await expect
    .poll(() => readBrowserVault(page, "Shelf/Projects/Projects.typ"))
    .toBe("= All projects\n")
  await expect(page.getByRole("tab", { name: "Projects" })).toHaveCount(0)
})

test("Ctrl+click and middle-click on the name open the folder note in a kept tab", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "= Home\n",
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Rocky.typ": "= Rocky\n",
  })
  await openBrowserVault(page)
  await nameOf(page, "Home").click()
  const tab = page.getByRole("tab", { name: "Projects", exact: true })
  for (const ask of [
    { modifiers: ["ControlOrMeta" as const] },
    { button: "middle" as const },
  ]) {
    await nameOf(page, "Projects").click(ask)
    await expect(tab).toBeVisible()
    await expect(tab).not.toHaveAccessibleDescription("Temporary tab")
    await expect(
      page.getByRole("tab", { name: "Home", exact: true }),
    ).toBeVisible()
    await expect(rowOf(page, "Rocky")).toHaveCount(0)
    await page.getByRole("button", { name: "Close Projects" }).click()
    await expect(tab).toHaveCount(0)
  }
})

test("the name can still be clicked in the narrowest sidebar", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Reading/Reading.typ": "= Reading\n",
    "Projects/Reading/Library/Library.typ": "= Library\n",
    "Projects/Reading/Library/Rocky.typ": "= Rocky\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const line = page.getByRole("separator", { name: "Resize left sidebar" })
  const at = await boxOf(line)
  await page.mouse.move(at.x + at.width / 2, at.y + 200)
  await page.mouse.down()
  await page.mouse.move(2, at.y + 200, { steps: 4 })
  await page.mouse.up()

  for (const name of ["Projects", "Reading", "Library"]) {
    await rowOf(page, name).hover()
    const { x, y, width, height } = await boxOf(nameOf(page, name))
    expect(width).toBeGreaterThanOrEqual(40)
    await page.mouse.click(x + width - 4, y + height / 2)
    await expect(page.getByRole("article", { name, exact: true })).toBeVisible()
  }

  // The buttons that don't fit are reached with Tab.
  const library = rowOf(page, "Library")
  await library.focus()
  const remove = library.getByRole("button", { name: "Delete Library" })
  await remove.focus()
  await expect(remove).toBeInViewport({ ratio: 0.9 })
  await page.keyboard.press("Enter")
  await expect(library).toHaveCount(0)
})
