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

// The settings of a folder, in its `.rocky.json` (issue #157). The first
// compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const FILE = "Work/.rocky.json"

async function start(page: Page, files: Record<string, string> = {}) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Templates/Meeting.typ": "= {{ title }}\n\nPeople:\n",
    "Work/Overview.typ": "/*---\ntitle: All of it\nicon: map\n---*/\n= One\n",
    "Work/Deep/Acme.typ": "= Acme\n",
    ...files,
  })
  await openBrowserVault(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const dialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name: `Folder settings: ${name}` })
const confirm = (page: Page, name: string) =>
  dialog(page, name).getByRole("button", { name: "Confirm" }).click()

test("a folder shows what is chosen for it, and keeps that when renamed", async ({
  page,
}) => {
  const before = '{\r\n\t"mine" : [1.0],\r\n\t"title":"Old"\r\n}\r\n'
  await start(page, { [FILE]: before, "Work/Work.typ": "= Two\n" })
  await rowAction(page, "Old", "Folder settings…")
  const settings = dialog(page, "Work")
  await settings.getByLabel("Folder note").selectOption("Overview.typ")
  await expect(
    settings.getByText("From the folder note Overview"),
  ).toBeVisible()
  const title = settings.getByLabel("Title", { exact: true })
  await title.fill("")
  await title.click()
  await page.getByRole("option", { name: "All of it" }).click()
  await settings.getByLabel("Open by default in the file tree").check()
  await confirm(page, "Work")

  await expect(settings).toBeHidden()
  await expect(row(page, "All of it")).toHaveAttribute("aria-expanded", "true")
  expect(await readBrowserVault(page, FILE)).toBe(
    '{\r\n\t"mine" : [1.0],\r\n\t"title":"All of it",\r\n\t"index": "Overview.typ",\r\n\t"open": true\r\n}\r\n',
  )
  // The other note is one like any other now.
  await expect(row(page, "Work")).toBeVisible()

  await sidebar(page)
    .getByRole("button", { name: "All of it", exact: true })
    .click()
  await expect(
    page
      .locator("[data-tab-toolbar]")
      .getByRole("button", { name: "All of it", exact: true }),
  ).toHaveAttribute("title", "Show Work in the file tree")

  await rowAction(page, "All of it", "Rename…")
  const field = sidebar(page).getByRole("textbox", {
    name: "New name for Work",
  })
  await expect(field).toHaveValue("Work")
  await field.fill("Jobs")
  await field.press("Enter")
  await expect(row(page, "All of it")).toHaveAttribute("data-path", "Jobs")
  expect(await readBrowserVault(page, "Jobs/Overview.typ")).toContain("= One")
  // The open note followed its folder, and has its own name.
  await expect(
    page.getByRole("tab", { name: "Overview", exact: true, selected: true }),
  ).toBeVisible()
  await expect(
    page
      .locator("[data-tab-toolbar]")
      .getByTitle("Show Jobs/Overview.typ in the file tree"),
  ).toBeVisible()
})

test("a folder has an icon of its own, over that of its note", async ({
  page,
}) => {
  await start(page)
  await row(page, "Work").click()
  await rowAction(page, "Overview", "Use as folder note")
  await expect(row(page, "Overview")).toBeHidden()
  const map = row(page, "Work").locator("svg.lucide-map")
  await expect(map).toBeVisible()

  await rowAction(page, "Work", "Change icon")
  const icons = page.getByRole("dialog", { name: "Change the icon of Work" })
  await icons.getByRole("searchbox", { name: "Search icons" }).fill("rocket")
  await icons.getByRole("option", { name: "rocket", exact: true }).click()
  await icons.getByRole("button", { name: "Confirm" }).click()
  await expect(row(page, "Work").locator("svg.lucide-rocket")).toBeVisible()
  expect(await readBrowserVault(page, FILE)).toBe(
    '{\n  "index": "Overview.typ",\n  "icon": "rocket"\n}\n',
  )
})

test("new notes start from the template of the closest folder", async ({
  page,
}) => {
  await start(page)
  // The vault's own, from the space below the rows.
  const tree = sidebar(page).getByRole("tree")
  const box = await tree.boundingBox()
  if (!box) throw new Error("the tree is not shown")
  await page.mouse.click(box.x + 40, box.y + box.height + 15, {
    button: "right",
  })
  await page.getByRole("menuitem", { name: "Folder settings…" }).click()
  const vault = dialog(page, "top level")
  await expect(vault.getByLabel("Title", { exact: true })).toHaveCount(0)
  await vault.getByLabel("Typst note").selectOption("Meeting")
  await confirm(page, "top level")
  await expect(vault).toBeHidden()

  await row(page, "Work").click()
  await row(page, "Deep").click()
  await newFile(page, "Typst note")
  const name = sidebar(page).getByRole("textbox", { name: "Typst note name" })
  await name.fill("Plan")
  await name.press("Enter")
  await expect(
    page.getByRole("article", { name: "Plan", exact: true }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Work/Deep/Plan.typ")).toBe(
    "= Plan\n\nPeople:\n",
  )

  // A note inside a note, and a folder that wants none.
  await rowAction(page, "Plan", "New note inside")
  const inside = sidebar(page).getByRole("textbox", { name: "Note name" })
  await inside.fill("Part")
  await inside.press("Enter")
  await expect(
    page.getByRole("article", { name: "Part", exact: true }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Work/Deep/Plan/Part.typ")).toBe(
    "= Part\n\nPeople:\n",
  )

  await rowAction(page, "Deep", "Folder settings…")
  await dialog(page, "Deep").getByLabel("Typst note").selectOption("None")
  await confirm(page, "Deep")
  await expect(dialog(page, "Deep")).toBeHidden()
  await rowAction(page, "Deep", "Typst note")
  await name.fill("Blank")
  await name.press("Enter")
  await expect(
    page.getByRole("article", { name: "Blank", exact: true }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Work/Deep/Blank.typ")).toBe("")
})

test("a file edited by another program shows, or is said to be broken", async ({
  page,
}) => {
  await start(page)
  await expect(row(page, "Work")).toBeVisible()
  await seedBrowserVault(page, { [FILE]: '{ "title": "Business" }' })
  await expect(row(page, "Business")).toBeVisible()

  await seedBrowserVault(page, { [FILE]: '{ "title": ' })
  await expect(row(page, "Work")).toBeVisible()
  await rowAction(page, "Work", "Folder settings…")
  await expect(dialog(page, "Work").getByRole("alert")).toContainText(
    "Work/.rocky.json is not valid JSON",
  )
  await expect(
    dialog(page, "Work").getByRole("button", { name: "Confirm" }),
  ).toBeDisabled()
  expect(await readBrowserVault(page, FILE)).toBe('{ "title": ')
})

test("the commands are for the open file", async ({ page }) => {
  await start(page)
  await row(page, "Work").click()
  await sidebar(page)
    .getByRole("button", { name: "Overview", exact: true })
    .click()
  await expect(
    page.getByRole("article", { name: "Overview", exact: true }),
  ).toBeVisible()
  await page.keyboard.press("Control+p")
  await page.keyboard.type("Use the open note as its folder note")
  await page.keyboard.press("Enter")
  await expect(row(page, "Overview")).toBeHidden()
  await page.keyboard.press("Control+p")
  await page.keyboard.type("Settings of the open file's folder")
  await page.keyboard.press("Enter")
  await expect(dialog(page, "Work").getByLabel("Folder note")).toHaveValue(
    "Overview.typ",
  )
  await page.keyboard.press("Escape")

  // Moved, it leaves the folder, which has no folder note then.
  await page.keyboard.press("Control+p")
  await page.keyboard.type("Move the open file to")
  await page.keyboard.press("Enter")
  await expect(
    page
      .getByRole("dialog", { name: "Move Overview to…" })
      .getByRole("textbox"),
  ).toBeFocused()
  await page.keyboard.type("Templates")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Templates/Overview.typ"))
    .toContain("= One")
  await expect.poll(() => readBrowserVault(page, FILE)).toBeNull()
  await expect(row(page, "Work")).toBeVisible()
})
