import type { Locator, Page } from "@playwright/test"

import {
  newFile,
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The order of a folder's items, with separators and links (issue #158). The
// first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const FILE = "Work/.rocky.json"

async function start(page: Page, files: Record<string, string> = {}) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Work/Alpha.typ": "= Alpha\n",
    "Work/Beta.typ": "/*---\ntitle: Second\n---*/\n= Beta\n",
    "Work/Gamma.typ": "= Gamma\n",
    "Work/Deep/Inner.typ": "= Inner\n",
    ...files,
  })
  await openBrowserVault(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Folder settings: Work" })
const handles = (page: Page) =>
  dialog(page).getByRole("button", { name: /^Move / })
const handle = (page: Page, name: string) =>
  dialog(page).getByRole("button", { name: `Move ${name}`, exact: true })
const confirm = (page: Page) =>
  dialog(page).getByRole("button", { name: "Confirm" }).click()

async function pick(page: Page, name: string, action: string) {
  await dialog(page)
    .getByRole("button", { name: `Options for ${name}`, exact: true })
    .click()
  await page.getByRole("menu").getByText(action, { exact: true }).click()
}

/** What the tree lists, from top to bottom, separators too. */
const listed = (page: Page) =>
  sidebar(page)
    .getByRole("tree")
    .locator("> li")
    .evaluateAll((lines) =>
      lines.map(
        (line) =>
          line.getAttribute("aria-label") ?? `-${line.textContent?.trim()}`,
      ),
    )

async function center(at: Locator) {
  const box = await at.boundingBox()
  if (!box) throw new Error("it is not shown")
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

test("the tree has the order, separators and links of the dialog", async ({
  page,
}) => {
  await start(page)
  await row(page, "Work").click()
  expect(await listed(page)).toEqual(["Work", "Deep", "Alpha", "Beta", "Gamma"])
  await rowAction(page, "Work", "Reorder items…")
  await expect(handles(page)).toHaveCount(4)

  // Gamma before Deep, by its handle.
  const from = await center(handle(page, "Gamma"))
  const to = await center(handle(page, "Deep"))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y - 20, { steps: 4 })
  await page.mouse.move(to.x, to.box.y + 2, { steps: 8 })
  await page.mouse.up()
  await expect(handles(page).first()).toHaveAccessibleName("Move Gamma")

  await handle(page, "Gamma").focus()
  await dialog(page).getByRole("button", { name: "Add separator" }).click()
  await page.getByLabel("Label (optional)").fill("Later")
  await page.keyboard.press("Enter")
  await expect(handle(page, "Later")).toBeFocused()
  await dialog(page).getByRole("button", { name: "Add link" }).click()
  await page.getByLabel("Address").fill("example.com/docs")
  await page.getByLabel("Title (optional)").fill("Manual")
  await page.keyboard.press("Enter")
  await expect(handle(page, "Manual")).toBeFocused()
  await page.keyboard.press("Alt+End")
  await expect(handle(page, "Manual")).toBeFocused()
  await pick(page, "Beta", "Show as Second")
  expect(await readBrowserVault(page, FILE)).toBeNull()
  await confirm(page)
  await expect(dialog(page)).toBeHidden()

  await expect(row(page, "Second")).toBeVisible()
  expect(await listed(page)).toEqual([
    "Work",
    "Gamma",
    "-Later",
    "Deep",
    "Alpha",
    "Second",
    "Manual, web link",
  ])
  expect(await readBrowserVault(page, FILE)).toBe(`{
  "items": [
    "Gamma.typ",
    { "separator": "Later" },
    "Deep",
    "Alpha.typ",
    { "path": "Beta.typ", "showAs": "Second" },
    { "link": "https://example.com/docs", "title": "Manual" }
  ]
}
`)

  // The keys and the counts leave the separator out.
  await row(page, "Gamma").focus()
  await page.keyboard.press("ArrowDown")
  await expect(row(page, "Deep")).toBeFocused()
  await expect(row(page, "Deep")).toHaveAttribute("aria-posinset", "2")
  await expect(row(page, "Deep")).toHaveAttribute("aria-setsize", "5")

  await page
    .context()
    .route("https://example.com/**", (route) =>
      route.fulfill({ body: "the manual", contentType: "text/html" }),
    )
  const opened = page.waitForEvent("popup")
  await row(page, "Manual, web link").click()
  expect((await opened).url()).toBe("https://example.com/docs")

  // A new file is after them, and a renamed one keeps its place.
  await row(page, "Gamma").click()
  await newFile(page, "Typst note")
  const name = sidebar(page).getByRole("textbox", { name: "Typst note name" })
  await name.fill("Aaa")
  await name.press("Enter")
  await expect(row(page, "Aaa")).toBeVisible()
  await rowAction(page, "Alpha", "Rename…")
  const field = sidebar(page).getByRole("textbox", { name: /New name/ })
  await field.fill("Zeta")
  await field.press("Enter")
  await expect(row(page, "Zeta")).toBeVisible()
  expect((await listed(page)).slice(3)).toEqual([
    "Deep",
    "Zeta",
    "Second",
    "Manual, web link",
    "Aaa",
  ])
})

test("a folder shows its contents in its place, where files can be made and dropped", async ({
  page,
}) => {
  await start(page, {
    [FILE]: '{ "items": ["Gamma.typ", {"separator": "In"}, "Deep"] }',
  })
  await row(page, "Work").click()
  await rowAction(page, "Work", "Reorder items…")
  await pick(page, "Deep", "Show its contents here")
  await confirm(page)
  await expect(row(page, "Inner")).toBeVisible()
  await expect(row(page, "Deep")).toBeHidden()

  await row(page, "Inner").click()
  await newFile(page, "Typst note")
  const name = sidebar(page).getByRole("textbox", { name: "Typst note name" })
  await name.fill("Other")
  await name.press("Enter")
  await expect(row(page, "Other")).toBeVisible()
  expect(await readBrowserVault(page, "Work/Deep/Other.typ")).not.toBeNull()

  // Dragging in the tree moves the file, and never orders.
  await row(page, "Alpha").dragTo(row(page, "Inner"))
  await expect(row(page, "Alpha")).toHaveAttribute(
    "data-path",
    "Work/Deep/Alpha.typ",
  )
  expect(await listed(page)).toEqual([
    "Work",
    "Gamma",
    "-In",
    "Alpha",
    "Inner",
    "Other",
    "Beta",
  ])
  // On a separator, it goes to the folder that has it.
  await row(page, "Alpha").dragTo(
    sidebar(page).locator("[data-separator]").first(),
  )
  await expect(row(page, "Alpha")).toHaveAttribute(
    "data-path",
    "Work/Alpha.typ",
  )
})

test("sorting by name says what goes, and what came meanwhile stays", async ({
  page,
}) => {
  const items = '["Gamma.typ", {"separator": "S"}, "Alpha.typ"]'
  await start(page, { [FILE]: `{"title": "Work", "items": ${items}}` })
  await row(page, "Work").click()
  await rowAction(page, "Work", "Reorder items…")
  await expect(handles(page)).toHaveCount(5)
  // Another program adds a separator and a file while the dialog is open.
  await seedBrowserVault(page, {
    [FILE]: `{"title": "Work", "items": ["Gamma.typ", {"separator": "S"}, {"separator": "T"}, "Alpha.typ"]}`,
  })
  await handle(page, "Alpha").focus()
  await page.keyboard.press("Alt+Home")
  await confirm(page)
  await expect(dialog(page)).toBeHidden()
  await expect
    .poll(() => listed(page))
    .toEqual(["Work", "Alpha", "Gamma", "-S", "-T", "Deep", "Beta"])

  await rowAction(page, "Work", "Reorder items…")
  await dialog(page).getByRole("button", { name: "Sort by name" }).click()
  const asked = page.getByRole("dialog", { name: "Sort by name?" })
  await expect(asked.getByText("2 separators")).toBeVisible()
  await asked.getByRole("button", { name: "Sort by name", exact: true }).click()
  await confirm(page)
  await expect(dialog(page)).toBeHidden()
  await expect
    .poll(() => listed(page))
    .toEqual(["Work", "Deep", "Alpha", "Beta", "Gamma"])
  expect(await readBrowserVault(page, FILE)).toBe('{"title": "Work"}')
})

test("a folder with 5,000 items opens its tab at once", async ({ page }) => {
  const files = Array.from({ length: 5000 }, (_, at) => [
    `Work/Note ${at}.typ`,
    "",
  ])
  await start(page, Object.fromEntries(files))
  await expect(row(page, "Work")).toBeVisible()
  await row(page, "Work").click()
  await row(page, "Work").click({ button: "right" })
  const item = page.getByRole("menuitem", { name: "Reorder items…" })
  await expect(item).toBeVisible()
  const took = await item.evaluate(async (element) => {
    const before = performance.now()
    ;(element as HTMLElement).click()
    while (!document.querySelector("[data-item]"))
      await new Promise(requestAnimationFrame)
    return performance.now() - before
  })
  test.info().annotations.push({ type: "opened in", description: `${took} ms` })
  console.log(`opened in ${Math.round(took)} ms`)
  expect(took).toBeLessThan(1000)

  await handles(page).first().focus()
  await page.keyboard.press("End")
  await expect(handle(page, "Note 999")).toBeFocused()
  await page.keyboard.press("Alt+Home")
  await expect(handle(page, "Note 999")).toBeFocused()
  await expect(dialog(page).getByRole("status")).toHaveText(
    "Note 999: 1 of 5004",
  )
})
