// Files and folders dragged from the file tree to the rest of the window.
import type { Locator, Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  openKept,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { pdfWithPages } from "./pdf-file.ts"
import { boxOf, dropLabel, dropPreview, settledPreview } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |"
const FILES = {
  "Home.typ": "/*---\nup: x\n---*/\nWelcome home\n",
  "Note.md": `---\nup: x\n---\n\nFirst\n\n${TABLE}\n`,
  "Paper.pdf": pdfWithPages(["One", "Two"]),
  "Work/Ideas.typ": "= Ideas\n",
  "Work/Plan.typ": "= Plan\n",
}

const panel = (page: Page, number: number) =>
  page.getByRole("region", { name: `Panel ${number}`, exact: true })
const row = (page: Page, path: string) =>
  sidebar(page).locator(`[data-path="${path}"]`)

async function start(page: Page) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown", "pdf"],
    }),
    ...FILES,
  })
  await openBrowserVault(page)
  await expandTree(page)
}

/** Waits until the page is drawn again, as it is between a hand's moves. */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )

/** Holds the row at `path` over a part of `target`. */
async function hold(page: Page, path: string, target: Locator, at: number[]) {
  const from = await boxOf(row(page, path))
  const box = await boxOf(target)
  const grip = { x: from.x + 60, y: from.y + from.height / 2 }
  const to = { x: box.x + box.width * at[0], y: box.y + box.height * at[1] }
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  // The first move over an element only enters it, and the next is over it; a
  // hand that rests keeps telling. So the last place is given twice.
  for (const part of [0.05, 0.4, 0.8, 1, 1]) {
    await page.mouse.move(
      grip.x + (to.x - grip.x) * part,
      grip.y + (to.y - grip.y) * part,
    )
    await drawn(page)
  }
}

/** Nothing in the vault moved. */
async function expectSameFiles(page: Page) {
  for (const [path, text] of Object.entries(FILES))
    if (typeof text === "string")
      expect(await readBrowserVault(page, path), path).toBe(text)
}

test("a file opens beside a PDF, exactly where the preview showed it", async ({
  page,
}) => {
  await start(page)
  await openKept(page, "Paper.pdf")
  await hold(page, "Work/Ideas.typ", panel(page, 1), [0.95, 0.5])
  await expect(dropLabel(page)).toHaveText("Open to the right")
  const shown = await settledPreview(page)
  await page.mouse.up()

  const ideas = panel(page, 2).getByRole("tab", { name: "Ideas", exact: true })
  await expect(ideas).toBeFocused()
  await expect(dropPreview(page)).toHaveCount(0)
  const real = await boxOf(panel(page, 2))
  for (const side of ["x", "y", "width", "height"] as const)
    expect(Math.abs(shown[side] - real[side]), side).toBeLessThanOrEqual(1)

  // In the middle of the PDF it moves there, as a file has one tab.
  await hold(page, "Work/Ideas.typ", panel(page, 1), [0.5, 0.5])
  await expect(dropLabel(page)).toHaveText("Open here")
  await page.mouse.up()
  await expect(panel(page, 2)).toHaveCount(0)
  await expect(panel(page, 1).getByRole("tab")).toHaveText([
    "Paper.pdf",
    "Ideas",
  ])
  await expectSameFiles(page)
})

test("a drop counts when what is under the pointer was just replaced", async ({
  page,
}) => {
  await start(page)
  await openKept(page, "Paper.pdf")
  await hold(page, "Work/Ideas.typ", panel(page, 1), [0.5, 0.5])
  await expect(dropLabel(page)).toHaveText("Open here")
  // As a page of the PDF does once it is drawn. The browser then only says that
  // the drag entered the new element, not that it is over it.
  const box = await boxOf(panel(page, 1))
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.evaluate(({ x, y }) => {
    const cover = document.createElement("div")
    cover.style.cssText = "position:absolute;inset:0"
    document.elementFromPoint(x, y)?.parentElement?.append(cover)
  }, at)
  await page.mouse.up()
  await expect(
    panel(page, 1).getByRole("tab", { name: "Ideas", exact: true }),
  ).toBeFocused()
})

test("a folder opens as a file tree of it", async ({ page }) => {
  await start(page)
  await openKept(page, "Paper.pdf")
  await hold(page, "Work", panel(page, 1), [0.5, 0.95])
  await expect(dropLabel(page)).toHaveText("Open below")
  await page.mouse.up()
  const tree = panel(page, 2).getByRole("tree", { name: "Files" })
  await expect(tree.locator("[data-path]")).toHaveCount(2)
  await expect(tree.locator('[data-path="Work/Plan.typ"]')).toBeVisible()
  await expectSameFiles(page)
})

test("the middle of a note takes a link, under its properties and not in a table", async ({
  page,
}) => {
  await start(page)
  await openKept(page, "Note")
  const table = panel(page, 1).locator("table")
  await expect(table).toBeVisible()
  await hold(page, "Work/Ideas.typ", table, [0.5, 0.5])
  await expect(dropLabel(page)).toHaveText("Insert link")
  await page.mouse.up()
  await expect
    .poll(() => readBrowserVault(page, "Note.md"))
    .toBe(`---\nup: x\n---\n\nFirst\n\n${TABLE}\n\n[[Ideas.typ]]\n`)

  await openKept(page, "Home")
  await panel(page, 1)
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Source" })
    .click()
  const title = panel(page, 1).getByRole("heading", { name: "Home" })
  await hold(page, "Work", title, [0.5, 0.5])
  await expect(dropLabel(page)).toHaveText("Insert link")
  await page.mouse.up()
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toBe('/*---\nup: x\n---*/\n#link("/Work")[Work]Welcome home\n')
})

test("a note in read mode is opened over, not written in", async ({ page }) => {
  await start(page)
  await openKept(page, "Home")
  await panel(page, 1)
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Read" })
    .click()
  await hold(page, "Work/Ideas.typ", panel(page, 1), [0.5, 0.5])
  await expect(dropLabel(page)).toHaveText("Open here")
  await page.mouse.up()
  await expect(
    panel(page, 1).getByRole("tab", { name: "Ideas", exact: true }),
  ).toBeFocused()
  await expectSameFiles(page)
})

test("Escape cancels a drag from the tree and leaves no overlay", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Playwright passes Escape on to a drag only in Chromium",
  )
  await start(page)
  await openKept(page, "Paper.pdf")
  await hold(page, "Work/Ideas.typ", panel(page, 1), [0.95, 0.5])
  await expect(dropPreview(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-tab-drag-overlay]")).toHaveCount(0)
  await page.mouse.up()
  await expect(panel(page, 2)).toHaveCount(0)
  await expect(panel(page, 1).getByRole("tab")).toHaveText(["Paper.pdf"])
  await expectSameFiles(page)
})
