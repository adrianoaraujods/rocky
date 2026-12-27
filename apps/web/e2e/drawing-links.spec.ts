// Links on the shapes and texts of drawings, made with the app's link picker
// (#125).
import { devices, type Page } from "@playwright/test"

import {
  openBrowserVault,
  openKept,
  readBrowserVault,
  reloadVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const PLAN = "Plan.excalidraw"

type Element = {
  id: string
  type: string
  text?: string
  link: string | null
  groupIds: string[]
  isDeleted: boolean
  containerId?: string | null
}

const box = (id: string, x: number, link: string | null = null) => ({
  id,
  type: "rectangle",
  x,
  y: 0,
  width: 160,
  height: 80,
  angle: 0,
  strokeColor: "#1e1e1e",
  backgroundColor: "#ffc9c9",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 0,
  opacity: 100,
  groupIds: [],
  frameId: null,
  roundness: null,
  seed: 1,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  boundElements: null,
  updated: 1,
  link,
  locked: false,
})

const drawing = (...elements: unknown[]) =>
  JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "rocky",
    elements,
    appState: {},
    files: {},
  })

async function start(page: Page, plan: string, files = {}) {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown", "excalidraw"],
    }),
    [PLAN]: plan,
    "Ideas.md": "Some ideas\n",
    "Work/Other note.md": "The other note\n\n# Next\n\nMore\n",
    ...files,
  })
  if (
    !process.env.ROCKY_SERVER_E2E_VAULT &&
    (page.viewportSize()?.width ?? 0) <= 640
  )
    await page.getByRole("button", { name: "Open sidebar" }).click()
  await openBrowserVault(page)
}

const frameTag = (page: Page) =>
  page.locator('iframe[title="Drawing (Excalidraw)"]:visible')
const frameOf = (page: Page) => frameTag(page).contentFrame()
const canvasOf = (page: Page) => frameOf(page).locator("canvas.interactive")
const editor = (page: Page) => frameOf(page).locator("textarea")
const picker = (page: Page) =>
  page.getByRole("dialog", { name: "Link to a file" })
const filter = (page: Page) => picker(page).getByLabel("Filter files")
/** Excalidraw's box for the link of what is selected. */
const linkBox = (page: Page) =>
  frameOf(page).locator(".excalidraw-hyperlinkContainer")
const shownLink = (page: Page) => linkBox(page).getByRole("link")

async function openDrawing(page: Page) {
  await openKept(page, "Plan")
  await expect(canvasOf(page)).toBeVisible()
  // The drawing is fitted to the page once it is there.
  await page.waitForTimeout(500)
}

/** A place in the page, from the middle of the drawing. */
async function at(page: Page, x = 0, y = 0): Promise<[number, number]> {
  const area = await canvasOf(page).boundingBox()
  if (!area) throw new Error("the canvas has no box")
  return [area.x + area.width / 2 + x, area.y + area.height / 2 + y]
}

/** Begins a text in the middle of an empty drawing. */
async function beginText(page: Page) {
  await page.mouse.click(...(await at(page)))
  await page.keyboard.press("t")
  await page.mouse.click(...(await at(page)))
  await expect(editor(page)).toBeFocused()
}

const elements = async (page: Page): Promise<Element[]> =>
  (
    JSON.parse((await readBrowserVault(page, PLAN)) ?? '{"elements":[]}') as {
      elements: Element[]
    }
  ).elements.filter(({ isDeleted }) => !isDeleted)

const links = async (page: Page) =>
  (await elements(page)).map(({ link }) => link)
const texts = async (page: Page) =>
  (await elements(page)).map(({ text, link }) => [text, link])

async function pick(page: Page, name: string) {
  await expect(filter(page)).toBeFocused()
  await page.keyboard.type(name)
  await page.keyboard.press("Enter")
  await expect(picker(page)).toHaveCount(0)
}

test("[[ in a text opens the picker, and the text gets the note's name and link", async ({
  page,
}) => {
  await start(page, drawing())
  await openDrawing(page)
  await beginText(page)
  await page.keyboard.type("[[")
  await pick(page, "idea")
  // The caret is after the name, and the text goes on.
  await expect(editor(page)).toHaveValue("Ideas")
  await page.keyboard.type(" now")
  await page.keyboard.press("Escape")
  await expect.poll(() => texts(page)).toEqual([["Ideas now", "[[Ideas]]"]])

  // The text and its link are one step to undo, and to do again.
  await page.keyboard.press("Control+z")
  await expect.poll(() => elements(page)).toEqual([])
  await page.keyboard.press("Control+Shift+z")
  await expect.poll(() => texts(page)).toEqual([["Ideas now", "[[Ideas]]"]])
})

test("[[ after other text keeps that text, with keys pressed at once", async ({
  page,
}) => {
  await start(page, drawing())
  await openDrawing(page)
  await beginText(page)
  await page.keyboard.type("see  now")
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft")
  await page.keyboard.type("[[idea")
  await expect(filter(page)).toHaveValue("idea")
  await page.keyboard.press("Enter")
  await expect(editor(page)).toHaveValue("see Ideas now")
  await page.keyboard.type("!")
  await expect(editor(page)).toHaveValue("see Ideas! now")
  await page.keyboard.press("Escape")
  await expect
    .poll(() => texts(page))
    .toEqual([["see Ideas! now", "[[Ideas]]"]])
})

test("cancelling the picker leaves the text as typed, with the caret in it", async ({
  page,
}) => {
  await start(page, drawing())
  await openDrawing(page)
  await beginText(page)
  await page.keyboard.type("before after")
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft")
  await page.keyboard.type("[[")
  await expect(filter(page)).toBeFocused()
  await page.keyboard.press("Escape")
  // Typed as soon as the drawing has the keyboard, all at once.
  // The browser takes a few milliseconds to give it to a frame's page.
  await expect
    .poll(() => editor(page).evaluate(() => document.hasFocus()))
    .toBe(true)
  await page.keyboard.type("one two")
  await expect(picker(page)).toHaveCount(0)
  await expect(editor(page)).toBeFocused()
  await expect(editor(page)).toHaveValue("before [[one twoafter")

  // Ctrl+K in the text too, and a click beside the picker.
  await page.keyboard.press("Control+k")
  await expect(filter(page)).toBeFocused()
  await page.mouse.click(5, 5)
  await expect(picker(page)).toHaveCount(0)
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type("!")
  await expect(editor(page)).toHaveValue("before [[one two!after")
  await page.keyboard.press("Escape")
  await expect
    .poll(() => texts(page))
    .toEqual([["before [[one two!after", null]])
})

test("[[ in the text of a shape links the shape", async ({ page }) => {
  await start(page, drawing(box("a", 0)))
  await openDrawing(page)
  await page.mouse.dblclick(...(await at(page)))
  await expect(editor(page)).toBeFocused()
  await page.keyboard.type("[[")
  await pick(page, "idea")
  await expect(editor(page)).toHaveValue("Ideas")
  await page.keyboard.press("Escape")
  await expect
    .poll(() => texts(page))
    .toEqual([
      [undefined, "[[Ideas]]"],
      ["Ideas", null],
    ])
  await page.keyboard.press("Control+z")
  await expect.poll(() => texts(page)).toEqual([[undefined, null]])
})

test("Ctrl+K links a shape, changes the link and takes an address, each one undo", async ({
  page,
}) => {
  await start(page, drawing(box("a", 0)))
  await openDrawing(page)
  await page.mouse.click(...(await at(page)))
  await page.keyboard.press("Control+k")
  await page.keyboard.type("idea")
  await page.keyboard.press("Enter")
  await expect.poll(() => links(page)).toEqual(["[[Ideas]]"])
  await expect(shownLink(page)).toHaveText("[[Ideas]]")

  await page.keyboard.press("Control+k")
  await pick(page, "https://example.com/a")
  await expect.poll(() => links(page)).toEqual(["https://example.com/a"])

  // As it is written, in Excalidraw's own box.
  await linkBox(page).getByRole("button", { name: "Edit" }).click()
  const field = linkBox(page).getByRole("textbox")
  await field.fill("Work/Other%20note.md")
  await field.press("Enter")
  await expect.poll(() => links(page)).toEqual(["Work/Other%20note.md"])

  await linkBox(page).getByRole("button", { name: "Remove" }).click()
  await expect.poll(() => links(page)).toEqual([null])

  for (const link of [
    "Work/Other%20note.md",
    "https://example.com/a",
    "[[Ideas]]",
    null,
  ]) {
    await page.keyboard.press("Control+z")
    await expect.poll(() => links(page)).toEqual([link])
  }

  // Cancelled, nothing changes and the drawing has the keyboard.
  await page.keyboard.press("Control+k")
  await expect(filter(page)).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(frameTag(page)).toBeFocused()
  await page.keyboard.press("Delete")
  await expect.poll(() => elements(page)).toEqual([])
})

test("a link that was undone stays so when the picker is cancelled", async ({
  page,
}) => {
  await start(page, drawing(box("a", 0)))
  await openDrawing(page)
  await page.mouse.click(...(await at(page)))
  await page.keyboard.press("Control+k")
  await pick(page, "idea")
  await expect.poll(() => links(page)).toEqual(["[[Ideas]]"])
  await page.keyboard.press("Control+z")
  await expect.poll(() => links(page)).toEqual([null])
  await page.keyboard.press("Control+k")
  await expect(filter(page)).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(picker(page)).toHaveCount(0)
  // Another edit, so that the drawing is saved.
  await page.keyboard.press("ArrowRight")
  await expect
    .poll(async () => (await readBrowserVault(page, PLAN)) ?? "")
    .toMatch(/"x": ?(?!0\b)\d/)
  expect(await links(page)).toEqual([null])

  // Excalidraw's own box has the link there is, too.
  await page.keyboard.press("Control+k")
  await pick(page, "idea")
  await expect(shownLink(page)).toHaveText("[[Ideas]]")
  const pencil = linkBox(page).getByRole("button", { name: "Edit" })
  await pencil.click()
  await linkBox(page).getByRole("textbox").fill("tel:123")
  await page.keyboard.press("Enter")
  await expect(shownLink(page)).toHaveText("tel:123")
  await page.keyboard.press("Control+z")
  await expect(shownLink(page)).toHaveText("[[Ideas]]")
  await pencil.click()
  await expect(linkBox(page).getByRole("textbox")).toHaveValue("[[Ideas]]")
  await page.keyboard.press("Enter")
  await expect.poll(() => links(page)).toEqual(["[[Ideas]]"])
})

test("Excalidraw's link button and menu open the picker, for a heading too", async ({
  page,
}) => {
  await start(page, drawing(box("a", 0)))
  await openDrawing(page)
  await page.mouse.click(...(await at(page)))
  await frameOf(page).getByRole("button", { name: "Add link" }).click()
  await expect(filter(page)).toBeFocused()
  await page.keyboard.type("other")
  await page.keyboard.press("Enter")
  await page
    .getByRole("dialog", { name: "Link to a heading in Other note.md" })
    .getByRole("button", { name: "Next" })
    .click()
  await expect.poll(() => links(page)).toEqual(["[[Other note#Next]]"])

  await page.mouse.click(...(await at(page)), { button: "right" })
  await frameOf(page)
    .locator(".context-menu")
    .getByRole("button", { name: /^Edit link/ })
    .click()
  await pick(page, "idea")
  await expect.poll(() => links(page)).toEqual(["[[Ideas]]"])
})

test("links survive copying, grouping and reopening, and are followed", async ({
  page,
}) => {
  const quoted = '[[The "big" plan]]'
  const file = drawing(
    box("a", -200, quoted),
    box("b", 0, "[[data#Sources: two]]"),
    box("c", 200, "./Work/Other%20note.md"),
  )
  await start(page, file, { 'The "big" plan.md': "Big\n" })
  await openDrawing(page)
  await page.mouse.click(...(await at(page)))
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Control+d")
  const all = [quoted, "[[data#Sources: two]]", "./Work/Other%20note.md"]
  await expect.poll(() => links(page)).toHaveLength(6)
  expect((await links(page)).toSorted()).toEqual([...all, ...all].toSorted())
  await page.keyboard.press("Control+g")
  await expect
    .poll(async () => {
      const found = await elements(page)
      return found.filter(({ groupIds }) => groupIds.length === 1).length
    })
    .toBe(3)
  expect((await links(page)).toSorted()).toEqual([...all, ...all].toSorted())
  await page.keyboard.press("Delete")
  await expect.poll(() => links(page)).toEqual(all)

  await reloadVault(page)
  await openDrawing(page)
  // The mark at the top right corner of the third box.
  await page.mouse.click(...(await at(page, 200 + 88, -48)))
  await expect(page.locator(".cm-content:visible")).toContainText(
    "The other note",
  )
  expect(await links(page)).toEqual(all)
})

test("a link to a script in a drawing's file leads nowhere", async ({
  page,
}) => {
  await start(
    page,
    drawing(box("a", 0, "javascript:parent.postMessage(1,'*')")),
  )
  await openDrawing(page)
  const pages = page.context().pages().length
  const [x, y] = await at(page, 88, -48)
  await page.mouse.click(x, y)
  await page.mouse.click(...(await at(page)))
  await expect(shownLink(page)).toHaveAttribute("href", "about:blank")
  await shownLink(page).click()
  await shownLink(page).click({ modifiers: ["Control"] })
  await page.waitForTimeout(500)
  expect(page.context().pages()).toHaveLength(pages)
  await expect(canvasOf(page)).toBeVisible()
})

test("a link made in a drawing follows a rename of its note", async ({
  page,
}) => {
  await start(page, drawing(box("a", 0)))
  await openDrawing(page)
  await page.mouse.click(...(await at(page)))
  await page.keyboard.press("Control+k")
  await pick(page, "idea")
  await expect.poll(() => links(page)).toEqual(["[[Ideas]]"])
  await sidebar(page).getByRole("button", { name: "Rename Ideas" }).click()
  await page.keyboard.press("Control+a")
  await page.keyboard.type("Thoughts")
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Update links", exact: true }).click()
  await expect.poll(() => links(page)).toEqual(["[[Thoughts]]"])
})

test.describe("on a phone", () => {
  const { viewport, deviceScaleFactor, hasTouch, userAgent } =
    devices["Pixel 7"]
  test.use({ viewport, deviceScaleFactor, hasTouch, userAgent })

  test("a shape is linked by touch, and its link followed", async ({
    page,
  }) => {
    await start(page, drawing(box("a", 0)))
    await sidebar(page).getByRole("button", { name: "Plan", exact: true }).tap()
    await expect(canvasOf(page)).toBeVisible()
    await page.waitForTimeout(500)
    await page.touchscreen.tap(...(await at(page)))
    await frameOf(page).getByRole("button", { name: "Edit", exact: true }).tap()
    await frameOf(page).getByRole("button", { name: "Add link" }).tap()
    await filter(page).fill("idea")
    await picker(page).getByRole("button", { name: /Ideas/ }).tap()
    await expect.poll(() => links(page)).toEqual(["[[Ideas]]"])

    // Following it from the box of the selected shape.
    await shownLink(page).tap()
    await expect(page.locator(".cm-content:visible")).toContainText(
      "Some ideas",
    )
  })

  test("[[ in a text is linked by touch", async ({ page }) => {
    await start(page, drawing())
    await sidebar(page).getByRole("button", { name: "Plan", exact: true }).tap()
    await expect(canvasOf(page)).toBeVisible()
    await frameOf(page).getByTestId("toolbar-text").tap({ force: true })
    await page.touchscreen.tap(...(await at(page)))
    await expect(editor(page)).toBeFocused()
    await page.keyboard.insertText("[[")
    await picker(page).getByRole("button", { name: /Ideas/ }).tap()
    await expect(editor(page)).toHaveValue("Ideas")
    await page.touchscreen.tap(...(await at(page, 0, 150)))
    await expect
      .poll(async () => (await texts(page))[0])
      .toEqual(["Ideas", "[[Ideas]]"])
  })
})
