import type { Page } from "@playwright/test"

import {
  newFile,
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Files and folders shown in other folders too (issue #159). The first compile
// loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const PLACE = "Place/.rocky.json"

async function start(page: Page, files: Record<string, string> = {}) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Work/Ideas.typ": "= Ideas\n",
    "Work/Deep/Inner.typ": "= Inner\n",
    "Place/Alpha.typ": "= Alpha\n",
    "Place/Beta.typ": "= Beta\n",
    ...files,
  })
  await openBrowserVault(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Folder settings: Place" })
const listed = (page: Page) =>
  sidebar(page)
    .getByRole("treeitem")
    .evaluateAll((rows) => rows.map((one) => one.getAttribute("aria-label")))

/** Has a file or folder show in `place` too, from its own menu. */
async function showAlsoIn(page: Page, name: string, place: string) {
  await rowAction(page, name, "Show also in…")
  const asked = page.getByRole("dialog", { name: /^Show .* also in…$/ })
  await asked.getByRole("textbox").fill(place)
  await page.keyboard.press("Enter")
  await expect(asked).toBeHidden()
}

test("a clone is added at a place, keeps it, and opens the one file", async ({
  page,
}) => {
  await start(page)
  await row(page, "Place").click()
  await rowAction(page, "Place", "Reorder items…")
  await dialog(page).getByRole("button", { name: "Move Alpha" }).focus()
  await dialog(page)
    .getByRole("button", { name: "Add existing file or folder…" })
    .click()
  const asked = page.getByRole("dialog", {
    name: "Add existing file or folder",
  })
  // What is there already is not offered, nor what it is in.
  await expect(asked.getByRole("listitem")).toHaveText([
    /Work/,
    /Deep/,
    /Inner/,
    /Ideas/,
  ])
  await asked.getByRole("textbox").fill("ideas")
  await page.keyboard.press("Enter")
  await expect(
    dialog(page).getByRole("button", { name: "Move Ideas" }),
  ).toBeFocused()
  await expect(dialog(page).getByText("Clone of Work/Ideas.typ")).toBeVisible()
  await dialog(page).getByRole("button", { name: "Confirm" }).click()
  await expect(dialog(page)).toBeHidden()
  const inPlace = ["Place", "Alpha", "Ideas, clone", "Beta"]
  await expect.poll(() => listed(page)).toEqual([...inPlace, "Work"])
  expect(await readBrowserVault(page, PLACE)).toBe(`{
  "items": [
    "Alpha.typ",
    "/Work/Ideas.typ",
    "Beta.typ"
  ]
}
`)
  await expect(
    row(page, "Ideas, clone").getByText("Clone", { exact: true }),
  ).toHaveAttribute("title", /Its home is Work\/Ideas\.typ/)

  // One tab, whichever of the two is opened.
  await row(page, "Ideas, clone").dblclick()
  await expect(page.getByRole("tab", { name: "Ideas" })).toBeVisible()
  await row(page, "Work").click()
  await row(page, "Ideas").click()
  await expect(page.getByRole("tab", { name: "Ideas" })).toHaveCount(1)

  // Renaming the file, and the folder it is in, keeps it.
  for (const [name, now] of [
    ["Ideas", "Thoughts"],
    ["Work", "Job"],
  ]) {
    await rowAction(page, name, "Rename…")
    const field = sidebar(page).getByRole("textbox", { name: /New name/ })
    await field.fill(now)
    await field.press("Enter")
    await expect(row(page, now)).toBeVisible()
  }
  expect(await readBrowserVault(page, PLACE)).toContain('"/Job/Thoughts.typ"')

  // Removing it leaves the file; deleting the file takes the clone.
  await row(page, "Thoughts, clone").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Remove clone" }).click()
  await expect(row(page, "Thoughts, clone")).toBeHidden()
  expect(await readBrowserVault(page, "Job/Thoughts.typ")).not.toBeNull()
  await showAlsoIn(page, "Thoughts", "Place")
  await expect(row(page, "Thoughts, clone")).toBeVisible()
  await rowAction(page, "Thoughts", "Delete file")
  await expect(row(page, "Thoughts, clone")).toBeHidden()
  expect(await readBrowserVault(page, PLACE)).not.toContain("Thoughts")
})

test("a folder's clone is used as the folder", async ({ page }) => {
  await start(page)
  await row(page, "Place").click()
  await showAlsoIn(page, "Work", "Place")
  await expect(row(page, "Work, clone")).toBeVisible()
  await row(page, "Work, clone").click()
  await expect(row(page, "Ideas")).toHaveCount(1)

  // A new file, by the clone's menu, has its name field there only.
  await row(page, "Work, clone").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Folder", exact: true }).click()
  const field = sidebar(page).getByRole("textbox", { name: "Folder name" })
  await expect(field).toHaveCount(1)
  await field.fill("Made")
  await field.press("Enter")
  await expect(row(page, "Made").first()).toBeVisible()

  // A file dropped on it goes to the real folder.
  await row(page, "Alpha").dragTo(row(page, "Work, clone"))
  await expect
    .poll(() => readBrowserVault(page, "Work/Alpha.typ"))
    .not.toBeNull()

  // Work cannot show Place, which shows it.
  await rowAction(page, "Place", "Show also in…")
  const asked = page.getByRole("dialog", { name: "Show Place also in…" })
  await expect(asked.getByText("There is no other place")).toBeVisible()
})

test("a plain note becomes a folder note to show something", async ({
  page,
}) => {
  await start(page, { "Place/Beta.typ": '= Beta\n#link("rocky:Ideas")[x]\n' })
  await row(page, "Place").click()
  await row(page, "Beta").click()
  await row(page, "Work").click()
  await showAlsoIn(page, "Ideas", "Beta")
  await expect(row(page, "Ideas, clone")).toBeVisible()
  expect(await readBrowserVault(page, "Place/Beta/Beta.typ")).toContain(
    "= Beta",
  )
  expect(await readBrowserVault(page, "Place/Beta/.rocky.json")).toContain(
    '"/Work/Ideas.typ"',
  )
  await expect(page.getByRole("tab", { name: "Beta" })).toHaveCount(1)
})

test("a clone whose file is gone is marked among the items", async ({
  page,
}) => {
  await start(page, {
    [PLACE]: '{ "items": ["/Work/Gone.typ", "Beta.typ"], "mine": 1.0 }',
  })
  await row(page, "Place").click()
  await expect.poll(() => listed(page)).not.toContain("Gone, clone")
  await rowAction(page, "Place", "Reorder items…")
  await expect(
    dialog(page).getByText("Nothing is at Work/Gone.typ any more"),
  ).toBeVisible()
  await dialog(page).getByRole("button", { name: "Remove Gone.typ" }).click()
  await dialog(page).getByRole("button", { name: "Confirm" }).click()
  await expect(dialog(page)).toBeHidden()
  const text = (await readBrowserVault(page, PLACE)) ?? ""
  expect(text).not.toContain("Gone")
  expect(text).toContain('"mine": 1.0')
})

test("a new file in the folder of a clone's row shows its field once", async ({
  page,
}) => {
  await start(page, { [PLACE]: '{ "items": ["/Work"] }' })
  await row(page, "Place").click()
  await row(page, "Work").click()
  await row(page, "Work, clone").click()
  await expect(row(page, "Ideas")).toHaveCount(2)
  await newFile(page, "Typst note")
  await expect(
    sidebar(page).getByRole("textbox", { name: "Typst note name" }),
  ).toHaveCount(1)
})
