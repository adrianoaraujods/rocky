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

/** Types `name` into the open name field and confirms it with Enter. */
async function enterName(page: Page, field: string, name: string) {
  const input = sidebar(page).getByRole("textbox", { name: field })
  await input.fill(name)
  await input.press("Enter")
}

test("create notes and folders, and rename them, within the note-name rules", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    "Projects/Rocky.typ": "= Rocky\n",
    "Plan#2.typ": "= Plan\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // A file made outside Rocky with a forbidden name is flagged.
  await expect(
    tree.getByRole("img", { name: /"#" separates a heading in a link/ }),
  ).toBeVisible()

  // A note created in a folder is a new, empty file there, opened right away.
  await tree.getByRole("button", { name: "New note in Projects" }).click()
  await enterName(page, "Note name", "Roadmap")
  await expect(
    tree.getByRole("button", { name: "Roadmap", exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole("article", { name: "Roadmap", exact: true }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Projects/Roadmap.typ")).toBe("")

  // Folders, at the root and inside other folders.
  await tree.getByRole("button", { name: "New folder", exact: true }).click()
  await enterName(page, "Folder name", "Archive")
  await tree.getByRole("button", { name: "New folder in Archive" }).click()
  await enterName(page, "Folder name", "2025")
  await expect(tree.getByText("2025", { exact: true })).toBeVisible()

  // A forbidden character is refused with the reason, keeping the old name.
  await tree.getByRole("button", { name: "Rename Ideas" }).click()
  await enterName(page, "New name for Ideas", "Ideas: 2026")
  await expect(tree.getByRole("alert")).toContainText(
    `Windows doesn't allow ":" in file names`,
  )
  await tree
    .getByRole("textbox", { name: "New name for Ideas" })
    .press("Escape")
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Ideas.typ")).toBe("= Ideas\n")

  await tree.getByRole("button", { name: "New note", exact: true }).click()
  await enterName(page, "Note name", "A#B")
  await expect(tree.getByRole("alert")).toContainText(
    `"#" separates a heading in a link`,
  )
  await tree.getByRole("textbox", { name: "Note name" }).press("Escape")
  await expect(
    tree.getByRole("button", { name: "A#B", exact: true }),
  ).toHaveCount(0)

  // Renaming a note renames its file.
  await tree.getByRole("button", { name: "Rename Ideas" }).click()
  await enterName(page, "New name for Ideas", "Thoughts")
  await expect(
    tree.getByRole("button", { name: "Thoughts", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toHaveCount(0)
  expect(await readBrowserVault(page, "Thoughts.typ")).toBe("= Ideas\n")
  expect(await readBrowserVault(page, "Ideas.typ")).toBeNull()

  // Renaming the open note keeps the edits made in it.
  await tree.getByRole("button", { name: "Rocky", exact: true }).click()
  const note = page.getByRole("article", { name: "Rocky", exact: true })
  await note.getByRole("textbox", { name: "Rocky source" }).focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Typed before the rename.")
  await tree.getByRole("button", { name: "Rename Rocky" }).click()
  await enterName(page, "New name for Rocky", "Rocky app")
  await expect(
    page.getByRole("article", { name: "Rocky app", exact: true }),
  ).toBeVisible()
  await expect
    .poll(() => readBrowserVault(page, "Projects/Rocky app.typ"))
    .toContain("Typed before the rename.")
  expect(await readBrowserVault(page, "Projects/Rocky.typ")).toBeNull()

  // Folders are renamed with what they hold.
  await tree.getByRole("button", { name: "Rename Projects" }).click()
  await enterName(page, "New name for Projects", "Work")
  await expect(tree.getByText("Work", { exact: true })).toBeVisible()

  await page.reload()
  await openBrowserVault(page)
  await expandTree(page)
  for (const name of ["Thoughts", "Roadmap", "Rocky app"])
    await expect(tree.getByRole("button", { name, exact: true })).toBeVisible()
  await expect(tree.getByText("2025", { exact: true })).toBeVisible()
  expect(await readBrowserVault(page, "Work/Rocky app.typ")).toContain(
    "Typed before the rename.",
  )
})

test("the tree works from the keyboard, and focus stays with the entry", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Archive/Old.typ": "= Old\n",
    "Work/Ideas.typ": "= Ideas\n",
    "Work/Shared.typ": "/*---\nparents:\n  - /Archive\n---*/\n= Shared\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const tree = sidebar(page)
  const item = (name: string) =>
    tree.getByRole("treeitem", { name, exact: true })

  // Arrows fold and move; what is folded away is gone.
  await item("Archive").focus()
  await page.keyboard.press("ArrowLeft")
  await expect(item("Old")).toHaveCount(0)
  await page.keyboard.press("ArrowDown")
  await expect(item("Work")).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(item("Ideas")).toBeFocused()

  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("article", { name: "Ideas", exact: true }),
  ).toBeVisible()
  await expect(item("Ideas")).toHaveAttribute("aria-selected", "true")

  // Escape restores the name, and the focus.
  await page.keyboard.press("F2")
  const field = tree.getByRole("textbox", { name: "New name for Ideas" })
  await expect(field).toBeFocused()
  await page.keyboard.type("Nope")
  await page.keyboard.press("Escape")
  await expect(item("Ideas")).toBeFocused()

  await page.keyboard.press("F2")
  await page.keyboard.type("Thoughts")
  await page.keyboard.press("Enter")
  await expect(item("Thoughts")).toBeFocused()
  expect(await readBrowserVault(page, "Work/Thoughts.typ")).toBe("= Ideas\n")

  // A note with a clone opens one field, on the row it was asked from.
  await item("Archive").focus()
  await page.keyboard.press("ArrowRight")
  await expect(item("Shared, clone")).toBeVisible()
  await item("Shared").focus()
  await page.keyboard.press("F2")
  await enterName(page, "New name for Shared", "Common")
  await expect(item("Common")).toBeFocused()

  await page.keyboard.press("Delete")
  await expect(item("Common")).toHaveCount(0)
  await expect(
    tree.getByRole("treeitem").and(page.locator(":focus")),
  ).toHaveCount(1)
  expect(await readBrowserVault(page, "Work/Common.typ")).toBeNull()
})

test("showing a row's actions moves nothing, and a cut name is readable", async ({
  page,
}) => {
  const long = "A client name that never fits in the width of a sidebar"
  await page.goto("/")
  await seedBrowserVault(page, { [`Work/${long}.typ`]: "= A\n" })
  await openBrowserVault(page)
  await expandTree(page)
  const tree = sidebar(page)
  const name = tree.getByText(long, { exact: true })
  const row = tree.locator(`[data-path="Work/${long}.typ"]`)
  await expect(tree.getByTitle(`Work/${long}.typ`)).toBeVisible()
  const before = {
    name: await name.boundingBox(),
    row: await row.boundingBox(),
  }

  await row.hover()

  const remove = tree.getByRole("button", { name: `Delete ${long}` })
  const after = { name: await name.boundingBox(), row: await row.boundingBox() }
  const button = await remove.boundingBox()
  expect(after.row).toEqual(before.row)
  expect(after.name?.x).toBe(before.name?.x)
  // The name gives way to the buttons instead of running under them.
  const actions = await tree
    .getByRole("button", { name: `New note in ${long}` })
    .boundingBox()
  if (!after.name || !actions || !button) throw new Error("No boxes")
  expect(after.name.x + after.name.width).toBeLessThanOrEqual(actions.x)
  expect(button.width).toBeGreaterThanOrEqual(24)
})

test("a new note is ready to be written in, Typst or Markdown", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    ".rocky/settings.json": JSON.stringify({ enabledPlugins: ["markdown"] }),
  })
  await openBrowserVault(page)
  for (const [button, name, file] of [
    ["New Typst note", "Fresh", "Fresh.typ"],
    ["New Markdown note", "Plain", "Plain.md"],
  ]) {
    await sidebar(page)
      .getByRole("button", { name: button, exact: true })
      .click()
    await enterName(page, "Note name", name)
    await expect(page.locator(".cm-content:focus")).toBeVisible({
      timeout: 60_000,
    })
    await page.keyboard.type("Written at once")
    await expect
      .poll(() => readBrowserVault(page, file))
      .toContain("Written at once")
  }
})
