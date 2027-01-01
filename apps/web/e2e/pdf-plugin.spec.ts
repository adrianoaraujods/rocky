import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { pdfWithPages } from "./pdf-file.ts"
import { boxOf } from "./tab-drag.ts"

// Opening a vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const PAPER = pdfWithPages(["Rocky reads page one", "Rocky reads page two"])

test("a PDF opens in a PDF tab with paging, zoom and selectable text, parsed in a Worker", async ({
  page,
}) => {
  const workers: string[] = []
  page.on("worker", (worker) => workers.push(worker.url()))
  await page.goto("/")
  await seedBrowserVault(page, { "Papers/paper.pdf": PAPER })
  await openBrowserVault(page)
  await expandTree(page)

  await sidebar(page)
    .getByRole("button", { name: "paper.pdf", exact: true })
    .click()

  await expect(page.getByRole("tab", { name: "paper.pdf" })).toBeVisible()
  const text = page.locator("[data-pdf-page='1'] .textLayer")
  await expect(text).toContainText("Rocky reads page one")
  await expect(page.getByText("of 2", { exact: true })).toBeVisible()
  // pdf.js did its work in a Worker of its own.
  expect(workers.some((url) => /pdf\.worker/.test(url))).toBe(true)

  // The page is drawn on a canvas, and its text can be selected.
  await expect(page.locator("[data-pdf-page='1'] canvas")).toBeVisible()
  await text.locator("span").first().dblclick()
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ""))
    .toMatch(/Rocky|reads|page|one/)

  await page.getByRole("button", { name: "Next page" }).click()
  await expect(page.locator("[data-pdf-page='2']")).toBeInViewport({
    ratio: 0.7,
  })
  await expect(page.locator("[data-pdf-page='2'] .textLayer")).toContainText(
    "Rocky reads page two",
  )
  await expect(page.getByRole("spinbutton", { name: "Page" })).toHaveValue("2")

  const canvas = page.locator("[data-pdf-page='2'] canvas")
  const before = (await canvas.boundingBox())?.width ?? 0
  await page.getByRole("button", { name: "Zoom in" }).click()
  await expect(page.getByText("125%", { exact: true })).toBeVisible()
  await expect
    .poll(async () => (await canvas.boundingBox())?.width ?? 0)
    .toBeGreaterThan(before * 1.2)
})

test("an open PDF is shown again when another program changes it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "paper.pdf": PAPER })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "paper.pdf", exact: true })
    .click()
  const text = page.locator("[data-pdf-page='2'] .textLayer")
  await page.getByRole("button", { name: "Next page" }).click()
  await expect(text).toContainText("Rocky reads page two")

  await seedBrowserVault(page, {
    "paper.pdf": pdfWithPages(["One", "Written again", "Three"]),
  })
  await expect(text).toContainText("Written again")
  await expect(page.getByText("of 3", { exact: true })).toBeVisible()
  await expect(page.getByRole("spinbutton", { name: "Page" })).toHaveValue("2")
})

/** Opens a vault with `pdf` in it as paper.pdf, and that file. */
async function openPaper(page: Page, pdf: string) {
  await page.goto("/")
  await seedBrowserVault(page, { "Note.typ": "= Note", "paper.pdf": pdf })
  await openBrowserVault(page)
  await openEntry(page, "paper.pdf")
  await expect(page.locator("[data-pdf-page='1'] canvas")).toBeVisible()
}

const openEntry = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()

const area = (page: Page) => page.getByRole("document", { name: "paper.pdf" })
const pageBox = (page: Page) => page.getByRole("spinbutton", { name: "Page" })
const scrollTop = (page: Page) => area(page).evaluate((it) => it.scrollTop)

test("a PDF of 1,000 pages scrolls with the keyboard and draws only the pages near the view", async ({
  page,
}) => {
  await openPaper(
    page,
    pdfWithPages(Array.from({ length: 1000 }, (_, i) => `Sheet ${i + 1}`)),
  )
  await area(page).focus()
  let before = await scrollTop(page)
  for (const key of ["ArrowDown", "PageDown", "Space"]) {
    await page.keyboard.press(key)
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(before)
    // A key scrolls smoothly in some browsers; the next one starts from rest.
    await settled(page)
    before = await scrollTop(page)
  }
  await page.keyboard.press("PageUp")
  await expect.poll(() => scrollTop(page)).toBeLessThan(before)

  await page.keyboard.press("End")
  await expect(pageBox(page)).toHaveValue("1000")
  await expect(page.locator("[data-pdf-page='1000'] canvas")).toBeVisible()
  await expect(page.locator("[data-pdf-page='1000'] .textLayer")).toContainText(
    "Sheet 1000",
  )
  expect(await page.locator("[data-pdf-page]").count()).toBeLessThan(6)

  await pageBox(page).fill("500")
  await pageBox(page).press("Enter")
  await expect(page.locator("[data-pdf-page='500'] canvas")).toBeVisible()
  await expect(pageBox(page)).toHaveValue("500")
  expect(await page.locator("[data-pdf-page]").count()).toBeLessThan(6)
})

/** Waits until the pages have stopped scrolling. */
async function settled(page: Page) {
  let last = -1
  await expect(async () => {
    const now = await scrollTop(page)
    const still = now === last
    last = now
    expect(still).toBe(true)
  }).toPass({ intervals: [100] })
}

test("text is selected across a page break, and stays selected out of sight", async ({
  page,
}) => {
  await openPaper(
    page,
    pdfWithPages(Array.from({ length: 30 }, (_, i) => `Sheet ${i + 1}`)),
  )
  await area(page).evaluate((it) => it.scrollTo(0, 60))
  await page.getByRole("button", { name: "Zoom out" }).click()
  await page.getByRole("button", { name: "Zoom out" }).click()
  await expect(page.getByText("50%", { exact: true })).toBeVisible()
  await area(page).evaluate((it) => it.scrollTo(0, 0))
  const line = (number: number) =>
    page.locator(`[data-pdf-page='${number}'] .textLayer span`).first()
  await expect(line(2)).toBeInViewport()
  const from = await boxOf(line(1))
  const to = await boxOf(line(2))
  await page.mouse.move(from.x + 1, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 20, from.y + 100, { steps: 5 })
  await page.mouse.move(to.x + to.width - 1, to.y + to.height / 2, {
    steps: 10,
  })
  await page.mouse.up()
  const selection = () =>
    page.evaluate(() => window.getSelection()?.toString().replace(/\s+/g, " "))
  expect(await selection()).toMatch(/^Sheet 1 ?Sheet 2$/)

  await area(page).evaluate((it) => it.scrollTo(0, it.scrollHeight))
  await expect(page.locator("[data-pdf-page='30'] canvas")).toBeVisible()
  await expect(page.locator("[data-pdf-page='1'] canvas")).toHaveCount(0)
  expect(await selection()).toMatch(/^Sheet 1 ?Sheet 2$/)
})

test("pages of other sizes and rotations have their own size, with the text over the picture", async ({
  page,
}) => {
  await openPaper(
    page,
    pdfWithPages([
      { text: "Upright", box: [300, 400] },
      { text: "Wide", box: [500, 200] },
      { text: "Quarter", box: [300, 400], rotate: 90 },
      { text: "Half", box: [300, 400], rotate: 180 },
      { text: "Three", box: [300, 400], rotate: 270 },
    ]),
  )
  const sizes = [
    [300, 400],
    [500, 200],
    [400, 300],
    [300, 400],
    [400, 300],
  ]
  for (const [index, [width, height]] of sizes.entries()) {
    await pageBox(page).fill(String(index + 1))
    await pageBox(page).press("Enter")
    const sheet = page.locator(`[data-pdf-page='${index + 1}']`)
    await expect(sheet.locator("canvas")).toBeVisible()
    await expect(sheet.locator(".textLayer span").first()).toBeVisible()
    const outer = await boxOf(sheet)
    expect([outer.width, outer.height]).toEqual([width, height])
    // Where the picture has ink is where the text layer has its line.
    const ink = await sheet.locator("canvas").evaluate((it) => {
      const canvas = it as HTMLCanvasElement
      const { data } = canvas
        .getContext("2d")!
        .getImageData(0, 0, canvas.width, canvas.height)
      let [left, top, right, bottom] = [Infinity, Infinity, 0, 0]
      for (let at = 0; at < data.length; at += 4)
        if (data[at] < 128 && data[at + 3] > 128) {
          const x = (at / 4) % canvas.width
          const y = Math.floor(at / 4 / canvas.width)
          left = Math.min(left, x)
          right = Math.max(right, x)
          top = Math.min(top, y)
          bottom = Math.max(bottom, y)
        }
      return { x: (left + right) / 2, y: (top + bottom) / 2 }
    })
    const line = await boxOf(sheet.locator(".textLayer span").first())
    expect(line.x + line.width / 2 - outer.x).toBeCloseTo(ink.x, -1)
    expect(line.y + line.height / 2 - outer.y).toBeCloseTo(ink.y, -1)
  }
})

test("a PDF is where it was left once its tab shows again, and Ctrl+wheel zooms at the pointer", async ({
  page,
}) => {
  await openPaper(
    page,
    pdfWithPages(Array.from({ length: 30 }, (_, i) => `Sheet ${i + 1}`)),
  )
  await pageBox(page).fill("12")
  await pageBox(page).press("Enter")
  const line = page.locator("[data-pdf-page='12'] .textLayer span").first()
  await expect(line).toBeInViewport()
  /** Zooms in once at the start of the line; how far that moved. */
  const zoomAtLine = async (percent: string) => {
    const before = await boxOf(line)
    await page.mouse.move(before.x + 1, before.y + 1)
    await page.keyboard.down("Control")
    await page.mouse.wheel(0, -100)
    await page.keyboard.up("Control")
    await expect(page.getByText(percent, { exact: true })).toBeVisible()
    const after = await boxOf(line)
    return { x: Math.abs(after.x - before.x), y: Math.abs(after.y - before.y) }
  }
  // Until the pages are wider than the view, they stay in its middle.
  expect((await zoomAtLine("125%")).y).toBeLessThan(3)
  expect((await zoomAtLine("150%")).y).toBeLessThan(3)
  expect((await zoomAtLine("200%")).y).toBeLessThan(3)
  const moved = await zoomAtLine("300%")
  expect(moved.x).toBeLessThan(3)
  expect(moved.y).toBeLessThan(3)
  const zoomed = await boxOf(line)

  const top = await scrollTop(page)
  // A tab that stays, so that the note opens beside it.
  await page.getByRole("tab", { name: "paper.pdf" }).dblclick()
  await openEntry(page, "Note")
  await expect(area(page)).toHaveCount(0)
  await page.getByRole("tab", { name: "paper.pdf" }).click()
  await expect(line).toBeInViewport()
  expect(Math.abs((await scrollTop(page)) - top)).toBeLessThanOrEqual(1)
  const back = await boxOf(line)
  expect(Math.abs(back.x - zoomed.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(back.y - zoomed.y)).toBeLessThanOrEqual(1)
})

test("a PDF opens when the plugin is on and stays out of the tree when it is off", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas",
    "paper.pdf": PAPER,
    ".rocky/settings.json": JSON.stringify({ enabledPlugins: ["image"] }),
  })
  await openBrowserVault(page)
  await expect(
    sidebar(page).getByText("paper.pdf", { exact: true }),
  ).toHaveCount(0)

  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("tab", { name: "Plugins" }).click()
  await settings.getByRole("switch", { name: "PDF" }).check()
  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, ".rocky/settings.json")) ?? "{}",
      ),
    )
    .toMatchObject({ enabledPlugins: ["image", "pdf"] })
  await page.keyboard.press("Escape")

  await sidebar(page)
    .getByRole("button", { name: "paper.pdf", exact: true })
    .click()
  await expect(page.locator("[data-pdf-page='1'] .textLayer")).toContainText(
    "Rocky reads page one",
  )
})
