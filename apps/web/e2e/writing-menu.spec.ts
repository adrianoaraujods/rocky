import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The menu for writing in a note. The first compile loads the engine's WASM
// and fonts in a worker.
test.setTimeout(120_000)

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"

async function open(page: Page, name: string, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["markdown", "templates", "image"],
    }),
    ...files,
  })
  await openBrowserVault(page)
  const [stem = ""] = name.split(".")
  await sidebar(page).getByRole("button", { name: stem, exact: true }).click()
  await expect(page.locator(".cm-content").first()).toBeVisible()
}

const saved = (page: Page, name: string) =>
  expect.poll(() => readBrowserVault(page, name))
const menu = (page: Page) => page.getByRole("menu", { name: "Writing" })
const editor = (page: Page) => page.locator(".cm-content").first()

/** An item of any kind, by what it says before its shortcut. */
const item = (page: Page, name: string) =>
  page
    .locator("[role^=menuitem]")
    .filter({ hasText: new RegExp(`^${name}(?:Ctrl\\+.*)?$`) })

/** Picks an item, through the submenus on the way to it. */
async function pick(page: Page, ...names: string[]) {
  for (const name of names) await item(page, name).click()
}

/** Asks for the menu with the keyboard. */
async function menuKey(page: Page) {
  await page.keyboard.press("Shift+F10")
  // Firefox has its window system make the event, which a test does not reach.
  if (page.context().browser()?.browserType().name() === "firefox")
    await page.evaluate(() =>
      document.activeElement?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    )
}

const selection = (page: Page) =>
  page.evaluate(() => document.getSelection()?.toString())

/** Selects `text`, which is on one line of its own element. */
async function select(page: Page, text: Locator) {
  await text.dblclick()
  await expect.poll(() => selection(page)).not.toBe("")
}

test("formats the word selected in a Markdown note, and undoes it as one step", async ({
  page,
}) => {
  await open(page, "Home.md", { "Home.md": "One\n\nTwo\n" })
  const word = editor(page).getByText("Two")
  await select(page, word)
  await word.click({ button: "right" })
  await expect(
    menu(page).getByRole("menuitem", { name: "Copy", exact: true }),
  ).toBeEnabled()
  await pick(page, "Format", "Bold")
  await saved(page, "Home.md").toBe("One\n\n**Two**\n")
  await expect(menu(page)).toHaveCount(0)
  await expect(editor(page)).toBeFocused()

  // The selection is still the word.
  await page.keyboard.press("Control+i")
  await saved(page, "Home.md").toBe("One\n\n***Two***\n")
  await page.keyboard.press("Control+i")
  await saved(page, "Home.md").toBe("One\n\n**Two**\n")
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+z")
  await saved(page, "Home.md").toBe("One\n\nTwo\n")

  await editor(page).getByText("Two").click({ button: "right" })
  await pick(page, "Paragraph", "Heading 2")
  await saved(page, "Home.md").toBe("One\n\n## Two\n")
  await editor(page).getByText("Two").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Paragraph", exact: true }).click()
  await expect(
    page.getByRole("menuitemradio", { name: "Heading 2" }),
  ).toBeChecked()
})

test("writes Typst in a Typst note, whose block stays open", async ({
  page,
}) => {
  await open(page, "Plan.typ", { "Plan.typ": "= Plan\n\nBuy bread\n" })
  const frames = page.getByRole("figure", { name: "Rendered Typst" })
  await expect(frames).toHaveCount(2, { timeout: 60_000 })
  await frames.nth(1).click()
  const line = page.locator(".cm-line", { hasText: "Buy bread" })
  await select(page, line.getByText("Buy bread"))
  await line.click({ button: "right", position: { x: 8, y: 12 } })
  await expect(menu(page)).toBeVisible()
  await expect(line).toBeVisible()
  await expect(
    menu(page).getByRole("menuitem", { name: "Add external link" }),
  ).toHaveCount(0)
  await pick(page, "Format", "Highlight", "Red")
  await saved(page, "Plan.typ").toMatch(/^= Plan\n\n.*#highlight\(fill: red/)

  await page.locator(".typst-active-block").first().click({ button: "right" })
  await item(page, "Paragraph").click()
  await expect(item(page, "Body")).toBeChecked()
  await expect(item(page, "Task list")).toHaveCount(0)
  await item(page, "Bullet list").click()
  await saved(page, "Plan.typ").toMatch(/^= Plan\n\n- .*#highlight/)
})

test("Add link in a Typst note offers the notes, and all of it can be undone", async ({
  page,
}) => {
  await open(page, "Plan.typ", {
    "Plan.typ": "= Plan\n\nBuy bread\n",
    "Shops.typ": "= Shops\n",
  })
  const frames = page.getByRole("figure", { name: "Rendered Typst" })
  await expect(frames).toHaveCount(2, { timeout: 60_000 })
  await frames.nth(1).click()
  await page.keyboard.press("Shift+Home")
  await menuKey(page)
  await pick(page, "Add link")
  await page.getByRole("option", { name: "Shops" }).click()
  await saved(page, "Plan.typ").toBe('= Plan\n\n#link("Shops")[Buy bread]\n')
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+z")
  await saved(page, "Plan.typ").toBe("= Plan\n\nBuy bread\n")
})

test("opens from the keyboard at the cursor, and keeps the selection", async ({
  page,
}) => {
  await open(page, "Home.md", { "Home.md": "One two\n" })
  const line = editor(page).getByText("One two")
  await select(page, line)
  const before = await selection(page)
  await menuKey(page)
  await expect(menu(page)).toBeVisible()
  const [box, at] = await Promise.all([
    menu(page).boundingBox(),
    line.boundingBox(),
  ])
  expect(Math.abs((box?.y ?? 0) - (at?.y ?? 0))).toBeLessThan(80)
  await page.keyboard.press("Escape")
  await expect(menu(page)).toHaveCount(0)
  await expect(editor(page)).toBeFocused()
  expect(await selection(page)).toBe(before)
})

test("a long press selects the word, and keeps what is selected", async ({
  page,
}) => {
  await open(page, "Home.md", { "Home.md": "Bread and milk\n" })
  const text = editor(page).getByText("Bread and milk")
  await text.click()
  // Browsers that a test drives do not recognise a long press: these are the
  // events of one on Android.
  const longPress = () =>
    text.evaluate((element) => {
      const { left, top, height } = element.getBoundingClientRect()
      const init = {
        bubbles: true,
        cancelable: true,
        clientX: left + 6,
        clientY: top + height / 2,
        pointerType: "touch",
      }
      for (const type of ["pointerdown", "contextmenu", "pointerup"])
        element.dispatchEvent(new PointerEvent(type, init))
    })
  await longPress()
  await pick(page, "Format", "Bold")
  await saved(page, "Home.md").toBe("**Bread** and milk\n")

  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+a")
  await longPress()
  await pick(page, "Format", "Italic")
  await saved(page, "Home.md").toBe("*Bread and milk*\n")
})

test("a table's cell has its own items first, and writes in the cell", async ({
  page,
}) => {
  await open(page, "Home.md", {
    "Home.md": "| a |\n| --- |\n| one |\n\nEnd\n",
  })
  const cell = page.getByRole("table").getByText("one")
  await cell.click()
  await page.keyboard.press("Control+a")
  await cell.click({ button: "right" })
  await expect(page.getByRole("menu").getByRole("menuitem").first()).toHaveText(
    /Insert row above/,
  )
  await pick(page, "Format", "Bold")
  await saved(page, "Home.md").toBe("| a |\n| --- |\n| **one** |\n\nEnd\n")
  await page.keyboard.press("Control+z")
  await saved(page, "Home.md").toBe("| a |\n| --- |\n| one |\n\nEnd\n")

  await cell.click({ button: "right" })
  await pick(page, "Insert", "Horizontal line")
  await saved(page, "Home.md").toBe("| a |\n| --- |\n| one |\n\n---\n\nEnd\n")
})

test("Add link leaves the cursor in the target, and an embed is chosen in the picker", async ({
  page,
}) => {
  await open(page, "Home.md", { "Home.md": "See \n", "Rome.png": PNG })
  await editor(page).getByText("See").click()
  await page.keyboard.press("End")
  await menuKey(page)
  await pick(page, "Add link")
  await saved(page, "Home.md").toBe("See [[]]\n")
  await page.keyboard.type("Ideas")
  await saved(page, "Home.md").toBe("See [[Ideas]]\n")

  await page.keyboard.press("End")
  await menuKey(page)
  await pick(page, "Insert", "Embed other file…")
  const picker = page.getByRole("dialog", { name: "Embed other file" })
  await picker.getByRole("button", { name: /Rome/ }).click()
  await saved(page, "Home.md").toBe("See [[Ideas]]![[Rome.png]]\n")
  await expect(editor(page)).toBeFocused()
})

test("pastes and cuts, or says to use the keys", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Firefox asks the user to paste")
  await open(page, "Home.md", { "Home.md": "One\n" })
  const word = editor(page).getByText("One")
  await word.click({ button: "right" })
  await pick(page, "Paste")
  await expect(page.getByText(/Use Ctrl\+V to paste/)).toBeVisible()

  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await select(page, word)
  await word.click({ button: "right" })
  await pick(page, "Cut")
  await saved(page, "Home.md").toBe("\n")
  await menuKey(page)
  await pick(page, "Paste as plain text")
  await saved(page, "Home.md").toBe("One\n")
  await expect(page.getByText(/Use Ctrl\+V to paste/)).toHaveCount(0)
})

test("a note that is only read has Select all and Copy", async ({ page }) => {
  await open(page, "Plan.typ", { "Plan.typ": "= Plan\n\nBuy bread\n" })
  const frames = page.getByRole("figure", { name: "Rendered Typst" })
  await expect(frames).toHaveCount(2, { timeout: 60_000 })
  await page.getByRole("button", { name: "Read", exact: true }).click()
  await frames.nth(1).click({ button: "right" })
  await expect(menu(page).getByRole("menuitem")).toHaveText([
    /^Select all/,
    /^Copy/,
  ])
})
