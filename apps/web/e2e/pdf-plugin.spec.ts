import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** A valid PDF with one line of Helvetica text per page. */
function pdfWithPages(lines: string[]): string {
  const objects: string[] = []
  const pageIds = lines.map((_, index) => 4 + index * 2)
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>"
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${lines.length} >>`
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  lines.forEach((line, index) => {
    const content = `BT /F1 24 Tf 72 700 Td (${line}) Tj ET`
    objects[4 + index * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`
    objects[5 + index * 2] =
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
  })
  let out = "%PDF-1.4\n"
  const offsets: number[] = []
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`
  for (let id = 1; id < objects.length; id++) {
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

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
  const text = page.locator("[data-pdf-page] .textLayer")
  await expect(text).toContainText("Rocky reads page one")
  await expect(page.getByText("of 2", { exact: true })).toBeVisible()
  // pdf.js did its work in a Worker of its own.
  expect(workers.some((url) => /pdf\.worker/.test(url))).toBe(true)

  // The page is drawn on a canvas, and its text can be selected.
  await expect(page.locator("[data-pdf-page] canvas")).toBeVisible()
  await text.locator("span").first().dblclick()
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ""))
    .toMatch(/Rocky|reads|page|one/)

  await page.getByRole("button", { name: "Next page" }).click()
  await expect(text).toContainText("Rocky reads page two")
  await expect(page.getByRole("spinbutton", { name: "Page" })).toHaveValue("2")

  const canvas = page.locator("[data-pdf-page] canvas")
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
  const text = page.locator("[data-pdf-page] .textLayer")
  await expect(text).toContainText("Rocky reads page one")
  await page.getByRole("button", { name: "Next page" }).click()
  await expect(text).toContainText("Rocky reads page two")

  await seedBrowserVault(page, {
    "paper.pdf": pdfWithPages(["One", "Written again", "Three"]),
  })
  await expect(text).toContainText("Written again")
  await expect(page.getByText("of 3", { exact: true })).toBeVisible()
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
  await expect(page.locator("[data-pdf-page] .textLayer")).toContainText(
    "Rocky reads page one",
  )
})
