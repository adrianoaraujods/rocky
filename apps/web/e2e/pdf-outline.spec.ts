import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { type OutlineItem, pdfWithPages } from "./pdf-file.ts"
import { boxOf } from "./tab-drag.ts"

// Opening a vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const CHAPTERS: OutlineItem[] = Array.from({ length: 60 }, (_, index) => ({
  title: `Chapter ${index + 1}`,
  page: index + 1,
}))
CHAPTERS[1].items = [
  // 396 points up a page of 792, so half way down it.
  { title: "Half way", page: 2, to: "/XYZ 72 396 null" },
  { title: "Quarter", page: 3, to: "/FitH 594" },
]
CHAPTERS.push(
  // On its side: what is left on the page as written is at the top.
  { title: "Turned", page: 61, to: "/XYZ 306 null null" },
  { title: "Broken" },
  { title: "Website", url: "https://rocky.example/" },
)
const BOOK = pdfWithPages(
  [
    ...Array.from({ length: 60 }, (_, index) => `Sheet ${index + 1}`),
    { text: "Turned", rotate: 90 },
    "Last",
    "Very last",
  ],
  CHAPTERS,
)

test("the Outline tool lists a PDF's own outline, goes to its entries and marks the one in view", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Note.typ": "= In the note",
    "book.pdf": BOOK,
    "plain.pdf": pdfWithPages(["Plain"]),
  })
  await openBrowserVault(page)
  const open = async (name: string) => {
    await page.getByRole("tab", { name: "Files" }).click()
    await sidebar(page).getByRole("button", { name, exact: true }).click()
    await page.getByRole("tab", { name: "Outline" }).click()
  }
  const tool = page.getByRole("region", { name: "Outline" })
  const entry = (name: string) =>
    tool.getByRole("button", { name, exact: true })
  const area = page.getByRole("document", { name: "book.pdf" })
  /** How far down its page the top of the view is, but for the room there. */
  const partOf = async (number: number) => {
    const sheet = await boxOf(page.locator(`[data-pdf-page='${number}']`))
    const view = await boxOf(area)
    return (view.y + 16 - sheet.y) / sheet.height
  }

  await open("book.pdf")
  await expect(entry("Chapter 1")).toHaveAttribute("aria-current", "location")
  const indent = (name: string) =>
    entry(name).evaluate((row) =>
      Number.parseFloat(getComputedStyle(row).paddingLeft),
    )
  expect(await indent("Half way")).toBeGreaterThan(await indent("Chapter 2"))

  await entry("Half way").click()
  await expect(entry("Half way")).toHaveAttribute("aria-current", "location")
  expect(await partOf(2)).toBeCloseTo(0.5, 2)
  await entry("Quarter").click()
  await expect(entry("Quarter")).toHaveAttribute("aria-current", "location")
  expect(await partOf(3)).toBeCloseTo(0.25, 2)
  await entry("Turned").click()
  await expect(entry("Turned")).toHaveAttribute("aria-current", "location")
  expect(await partOf(61)).toBeCloseTo(0.5, 2)

  // The list follows the pages, both ways.
  await area.press("Home")
  await expect(entry("Chapter 1")).toHaveAttribute("aria-current", "location")
  await expect(entry("Chapter 1")).toBeInViewport()
  await expect(entry("Chapter 50")).not.toBeInViewport()
  const pageBox = page.getByRole("spinbutton", { name: "Page" })
  await pageBox.fill("50")
  await pageBox.press("Enter")
  await expect(entry("Chapter 50")).toHaveAttribute("aria-current", "location")
  await expect(entry("Chapter 50")).toBeInViewport({ ratio: 1 })

  await expect(entry("Broken")).toHaveAttribute("aria-disabled", "true")
  const popup = page.waitForEvent("popup")
  await entry("Website").click()
  await (await popup).close()

  await open("Note")
  await expect(entry("In the note")).toBeVisible()
  await expect(tool.getByRole("button")).toHaveCount(1)
  await open("plain.pdf")
  await expect(tool.getByText("This PDF has no outline.")).toBeVisible()
})
