import {
  openBrowserVault,
  readBrowserVault,
  reloadVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { ON, file, frame, pressCell } from "./spreadsheet.ts"

// The pages of the plugins and the engine take a while to load.
test.setTimeout(120_000)

test("shortcuts are recorded, removed and shown where commands are", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Home.typ": "first line\nsecond line\n",
    "Old.typ": "old\n",
  })
  await openBrowserVault(page)
  await page.getByRole("button", { name: "Workspace settings" }).click()
  await page.getByRole("tab", { name: "Shortcuts" }).click()
  const field = (name: string) => page.getByRole("textbox", { name })
  await field("Rename in the file tree").press("F4")
  await field("Insert link").press("Control+Shift+l")
  // In an editor, these keys delete the line unless the app has them.
  await field("Show Outline").press("Control+Shift+k")
  await field("Show Search").press("Alt+j")
  await expect(field("Show Search")).toHaveValue("Alt+J")
  await page
    .getByRole("button", { name: "Remove shortcut: Delete in the file tree" })
    .click()
  await expect(field("Delete in the file tree")).toHaveValue("")
  await expect
    .poll(async () =>
      JSON.parse((await readBrowserVault(page, ".rocky/settings.json")) ?? ""),
    )
    .toMatchObject({
      shortcuts: { "rename-file": "F4", "delete-file": null },
    })
  await reloadVault(page)

  const row = (name: string) =>
    sidebar(page).getByRole("treeitem", { name, exact: true })
  await row("Old").click({ button: "right" })
  await expect(page.getByRole("menuitem", { name: "Rename…" })).toContainText(
    "F4",
  )
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await row("Old").focus()
  await page.keyboard.press("Delete")
  await page.keyboard.press("F4")
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type("New")
  await page.keyboard.press("Enter")
  await expect(row("New")).toBeVisible()

  await row("Home").getByRole("button", { name: "Home", exact: true }).click()
  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("Control+Shift+k")
  await expect(
    page.getByRole("tab", { name: "Outline", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
  await expect(source).toContainText("first line")
  await source.focus()
  await page.keyboard.press("Alt+j")
  await expect(
    page.getByRole("tab", { name: "Search", exact: true }),
  ).toHaveAttribute("aria-selected", "true")

  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await source.focus()
  await page.keyboard.press("Control+Shift+l")
  await expect(picker).toBeVisible()
})

test("a spreadsheet has the changed shortcut for links too", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      ...JSON.parse(ON),
      shortcuts: { "insert-link": "F4" },
    }),
    "Plan.xlsx": "",
    "Ideas.typ": "ideas",
  })
  await openBrowserVault(page)
  await file(page, "Plan.xlsx").click()
  await expect(frame(page).locator("canvas").first()).toBeVisible()
  await pressCell(page, 1, 1)
  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await page.keyboard.press("Control+k")
  await page.keyboard.press("F4")
  await expect(picker).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(picker).toHaveCount(0)
  await page.keyboard.press("Control+k")
  await page.keyboard.press("ArrowDown")
  await expect(picker).toHaveCount(0)
})
