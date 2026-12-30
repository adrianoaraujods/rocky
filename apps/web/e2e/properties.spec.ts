import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  reloadVault,
  seedBrowserVault,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

async function openNote(
  page: Page,
  name: string,
  title = name,
): Promise<Locator> {
  await openBrowserVault(page)
  return showNote(page, name, title)
}

async function showNote(
  page: Page,
  name: string,
  title: string,
): Promise<Locator> {
  await page
    .getByRole("navigation", { name: "Vault" })
    .getByRole("button", { name, exact: true })
    .click()
  const note = page.getByRole("article", { name: title, exact: true })
  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }).first(),
  ).toBeVisible({ timeout: 60_000 })
  return note
}

test("a note's properties show in a panel and edits are written back as YAML", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Tips.typ":
      "/*---\ntitle: C# tips\ntags: [work]\nstatus: draft\n---*/\n= Tips\n\nUse `var`.\n",
  })

  // The title property is the note's display title.
  const note = await openNote(page, "Tips", "C# tips")
  await expect(note.getByRole("heading", { name: "C# tips" })).toBeVisible()

  // The panel shows the properties; the editor does not show the header.
  // (Found from the page: renaming the note renames its article.)
  const panel = page.getByRole("region", { name: "Properties" })
  await expect(panel.getByRole("combobox", { name: "title" })).toHaveValue(
    "C# tips",
  )
  await expect(panel.getByRole("combobox", { name: "tags" })).toHaveValue(
    "work",
  )
  await expect(panel.getByRole("combobox", { name: "status" })).toHaveValue(
    "draft",
  )
  await expect(note.locator(".cm-content")).not.toContainText("/*---")
  await expect(note.locator(".cm-content")).not.toContainText("status")

  // Edits go back into the header.
  const title = panel.getByRole("combobox", { name: "title" })
  await title.fill("C# tips & tricks")
  await title.press("Enter")
  await expect(title).toBeFocused()
  const tags = panel.getByRole("combobox", { name: "tags" })
  await tags.fill("work, dotnet")
  await tags.press("Enter")
  await panel.getByRole("button", { name: "Remove status" }).click()
  await panel
    .getByRole("combobox", { name: "New property name" })
    .fill("rating")
  await panel.getByRole("combobox", { name: "New property value" }).fill("5")
  await panel.getByRole("button", { name: "Add property" }).click()

  await expect(
    page.getByRole("article", { name: "C# tips & tricks", exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("status")).toHaveText("Saved")
  await expect
    .poll(() => readBrowserVault(page, "Tips.typ"))
    .toBe(
      "/*---\ntitle: C# tips & tricks\ntags: [work, dotnet]\nrating: 5\n---*/\n= Tips\n\nUse `var`.\n",
    )

  // After a reload the panel reads the saved header.
  await reloadVault(page)
  const reopened = await showNote(page, "Tips", "C# tips & tricks")
  await expect(
    reopened
      .getByRole("region", { name: "Properties" })
      .getByRole("combobox", { name: "rating" }),
  ).toHaveValue("5")
})

test("invalid properties are reported and the note still renders", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Broken.typ": "/*---\ntags: [work\n---*/\n= Broken\n\nStill renders.\n",
  })

  const note = await openNote(page, "Broken")

  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }).first(),
  ).toBeVisible()
  const panel = note.getByRole("region", { name: "Properties" })
  await expect(panel.getByRole("alert")).toContainText("unclosed bracket")

  // In source view the header is shown, with the problem as a diagnostic.
  await note.getByRole("button", { name: "Source", exact: true }).click()
  await expect(note.locator(".cm-content")).toContainText("tags: [work")
  await expect(note.locator(".cm-lint-marker-error")).toBeVisible()
})

test("editing a property moves nothing, and a name already used is refused beside it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Tips.typ": "/*---\nstatus: draft\nrating: 5\n---*/\n= Tips\n",
  })
  const note = await openNote(page, "Tips")
  const panel = note.getByRole("region", { name: "Properties" })
  const status = panel.getByRole("combobox", { name: "status" })
  const rating = panel.getByRole("combobox", { name: "rating" })
  // Measured within the panel: the note's save status above it is not its own.
  const place = async () => {
    const outer = await panel.boundingBox()
    const inner = await rating.boundingBox()
    if (!outer || !inner) throw new Error("The properties have no box")
    return { height: outer.height, rating: inner.y - outer.y }
  }
  const before = await place()
  await status.click()
  await status.fill("published")
  await status.press("Enter")
  await expect(status).toBeFocused()
  expect(await place()).toEqual(before)

  const name = panel.getByRole("combobox", { name: "New property name" })
  await name.fill("rating")
  await name.press("Enter")
  await expect(name).toHaveAccessibleDescription(/already has “rating”/)
  await expect(rating).toHaveValue("5")
})

const commented = (status: string) =>
  `/*---\n# About\nstatus: ${status} # why\n---*/`

test("a property edit keeps the comments, and the keyboard leaves the header whole", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Tips.typ": `${commented("draft")}\nFirst\n` })
  const note = await openNote(page, "Tips")
  const saved = () => readBrowserVault(page, "Tips.typ")
  const status = note.getByRole("combobox", { name: "status" })
  await status.fill("done")
  await status.press("Enter")
  await expect.poll(saved).toBe(`${commented("done")}\nFirst\n`)

  const content = note.locator(".cm-content")
  await content.click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.press("Backspace")
  await page.keyboard.type("The ")
  await expect.poll(saved).toBe(`${commented("done")}\nThe First\n`)
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Control+x")
  await page.keyboard.press("Backspace")
  await expect.poll(saved).toBe(`${commented("done")}\n`)
  await page.keyboard.press("Control+v")
  await expect.poll(saved).toBe(`${commented("done")}\nThe First\n`)
})

test("a note of only properties has a line to write on", async ({ page }) => {
  const header = "/*---\nstatus: draft\n---*/"
  await page.goto("/")
  await seedBrowserVault(page, { "Tips.typ": header })
  await openBrowserVault(page)
  await page
    .getByRole("navigation", { name: "Vault" })
    .getByRole("button", { name: "Tips", exact: true })
    .click()
  const content = page.getByRole("article").locator(".cm-content")
  await expect(page.getByRole("combobox", { name: "status" })).toBeVisible()
  await expect(content).toHaveText("")
  await content.click()
  await page.keyboard.type("hello")
  await expect
    .poll(() => readBrowserVault(page, "Tips.typ"))
    .toBe(`${header}\nhello`)
  await expect(content).toContainText("hello")
})
