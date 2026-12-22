import type { Locator, Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// What every document type shares inside its tab: a toolbar that stays, its
// own scrolling, clear problems and colours that follow the theme.

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const PLUGINS = JSON.stringify({
  enabledPlugins: ["image", "code", "pdf", "markdown", "excalidraw"],
})
const words = "Words that fill a line of the note. ".repeat(8)
const parts = (heading: string) =>
  Array.from(
    { length: 40 },
    (_, index) => `${heading} Part ${index}\n\n${words}\n`,
  ).join("\n")

/** A one-page PDF of an empty US Letter page. */
function emptyPdf(): string {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
  ]
  let out = "%PDF-1.4\n"
  let table = "0000000000 65535 f \n"
  objects.forEach((object, index) => {
    table += `${String(out.length).padStart(10, "0")} 00000 n \n`
    out += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  return `${out}xref\n0 4\n${table}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`
}

async function start(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": PLUGINS, ...files })
  await openBrowserVault(page)
}

const open = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()

const mode = (page: Page, name: string) =>
  page.getByRole("group", { name: "View" }).getByRole("button", { name })

async function box(locator: Locator) {
  const found = await locator.boundingBox()
  if (!found) throw new Error("not on screen")
  return found
}

/** The part of a source-mode note whose text is at the top of the tab. */
async function firstPart(page: Page): Promise<number> {
  const top = await box(page.locator("[data-tab-toolbar]"))
  const lines = page.locator(".cm-line", { hasText: /Part \d+$/ })
  for (const line of await lines.all()) {
    const place = await line.boundingBox()
    if (place && place.y >= top.y + top.height - 4)
      return Number(/\d+$/.exec((await line.textContent()) ?? "")?.[0])
  }
  throw new Error("no heading in view")
}

for (const [kind, file, heading] of [
  ["Typst", "Long.typ", "=="],
  ["Markdown", "Long.md", "##"],
] as const) {
  test(`a long ${kind} note scrolls in its own tab and keeps its place between view modes`, async ({
    page,
  }) => {
    await start(page, { [file]: `${parts(heading)}` })
    await open(page, "Long")
    const editor = page.locator(".cm-content").first()
    await expect(editor).toBeVisible()
    await mode(page, "Source").click()
    await expect(editor).toContainText(`${heading} Part 0`)

    const toolbar = await box(page.locator("[data-tab-toolbar]"))
    const area = await box(page.getByRole("region", { name: "Panel 1" }))
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
    await page.mouse.wheel(0, 2500)
    await expect.poll(() => firstPart(page)).toBeGreaterThan(5)
    // The window stays put: the bar and the vault's files are where they were.
    expect(await box(page.locator("[data-tab-toolbar]"))).toEqual(toolbar)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)

    const before = await firstPart(page)
    await mode(page, "Live preview").click()
    await expect(page.getByText(`${heading} Part`)).toHaveCount(0)
    await page.waitForTimeout(1700) // the place is held while frames land
    await mode(page, "Source").click()
    await page.waitForTimeout(500)
    expect(Math.abs((await firstPart(page)) - before)).toBeLessThanOrEqual(1)
  })
}

test("toolbars stay one row and inside a narrow panel, and a PDF fits it as it is resized", async ({
  page,
}) => {
  await start(page, {
    "Note.typ": "= Note",
    "Mark.md": "# Mark",
    "code.rs": "fn main() {}",
    "paper.pdf": emptyPdf(),
  })
  await open(page, "paper.pdf")
  const pdfPage = page.locator("[data-pdf-page]")
  await expect(pdfPage.locator("canvas")).toBeVisible()
  const wide = await box(page.locator("[data-tab-toolbar]"))

  await page.getByRole("button", { name: "Split panel" }).first().click()
  await page.getByRole("button", { name: "Split panel" }).first().click()
  await page.setViewportSize({ width: 1000, height: 700 })
  await open(page, "paper.pdf")
  const panel = page.getByRole("region", { name: "Panel 1" })
  const toolbar = panel.locator("[data-tab-toolbar]")
  await expect(async () => {
    const area = await box(panel)
    const sheet = await box(pdfPage)
    expect(area.width).toBeLessThan(300)
    expect(sheet.x).toBeGreaterThanOrEqual(area.x)
    expect(sheet.x + sheet.width).toBeLessThanOrEqual(area.x + area.width)
  }).toPass()

  for (const name of ["paper.pdf", "Note", "Mark", "code.rs"]) {
    await open(page, name)
    await expect(
      panel.getByRole("tab", { name: new RegExp(`^${name}`) }),
    ).toHaveAttribute("aria-selected", "true")
    const bar = await box(toolbar)
    expect(bar.height).toBe(wide.height)
    for (const button of await toolbar.getByRole("button").all()) {
      const place = await box(button)
      expect(place.x).toBeGreaterThanOrEqual(bar.x)
      expect(place.x + place.width).toBeLessThanOrEqual(bar.x + bar.width)
    }
  }
})

test("a damaged image says what is wrong instead of a broken picture", async ({
  page,
}) => {
  await start(page, { "bad.png": "not a png" })
  await open(page, "bad.png")
  await expect(page.getByRole("alert")).toContainText(
    "bad.png could not be shown",
  )
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
})

/** How light a CSS colour is drawn, 0 (black) to 255, over black. */
function lightness(locator: Locator, property: string) {
  return locator.evaluate((element, name) => {
    const context = document.createElement("canvas").getContext("2d")!
    context.fillRect(0, 0, 1, 1)
    context.fillStyle = getComputedStyle(element).getPropertyValue(name)
    context.fillRect(0, 0, 1, 1)
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data
    return (r + g + b) / 3
  }, property)
}

test("code selection and a drawing's frame are dark in dark mode", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await start(page, {
    "code.rs": "fn main() {}\n",
    "bad.excalidraw": "not a drawing",
  })
  await open(page, "code.rs")
  await page.locator("[data-code-editor] .cm-content").click()
  await page.keyboard.press("ControlOrMeta+a")
  const selection = page.locator(".cm-selectionBackground").first()
  await expect(selection).toBeAttached()
  expect(await lightness(selection, "background-color")).toBeLessThan(110)

  // A notice in the frame is light text on the app's dark page.
  await open(page, "bad.excalidraw")
  const notice = page
    .frameLocator('iframe[title="Drawing (Excalidraw)"]')
    .getByRole("alert")
  await expect(notice).toBeVisible()
  expect(await lightness(notice, "color")).toBeGreaterThan(200)
})
