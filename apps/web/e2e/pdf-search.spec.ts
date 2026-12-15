import {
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

const PAPER = pdfWithPages([
  "Rocky reads page one",
  "A quantum leap on page two",
])

test("PDF text is searchable once the PDF plugin's setting is on, and leaves the index when it is off", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\nnothing here",
    "Papers/paper.pdf": PAPER,
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "pdf"],
    }),
  })
  await openBrowserVault(page)
  await page.getByRole("tab", { name: "Search", exact: true }).click()
  const tool = page.getByRole("region", { name: "Search", exact: true })
  const query = tool.getByLabel("Search notes")

  // Off by default: nothing is read, nothing is kept.
  await query.fill("quantum")
  await expect(tool.getByText("No notes match")).toBeVisible()
  expect(await readBrowserVault(page, ".rocky/search-text.json")).toBeNull()

  await page.getByRole("tab", { name: "Files", exact: true }).click()
  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByLabel("Include PDF text in search").check()
  await page.keyboard.press("Escape")
  await page.getByRole("tab", { name: "Search", exact: true }).click()

  // The text is extracted in the background, then found by page.
  const hit = tool.getByRole("button", { name: /paper\.pdf.*Page 2/ })
  await expect(async () => {
    await query.fill("")
    await query.fill("QUANTUM")
    await expect(hit).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 60_000 })
  await expect(hit).toContainText("A quantum leap on page two")
  await expect(
    JSON.parse(
      (await readBrowserVault(page, ".rocky/search-text.json")) ?? "{}",
    ),
  ).toHaveProperty("types.pdf")

  await hit.click()
  await expect(page.getByRole("tab", { name: "paper.pdf" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(page.locator("[data-pdf-page] .textLayer")).toContainText(
    "Rocky reads page one",
  )

  // Turning it off removes the text from the index and from disk.
  await page.getByRole("tab", { name: "Files", exact: true }).click()
  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  await settings.getByLabel("Include PDF text in search").uncheck()
  await page.keyboard.press("Escape")
  await expect
    .poll(() => readBrowserVault(page, ".rocky/search-text.json"))
    .toBeNull()
  await page.getByRole("tab", { name: "Search", exact: true }).click()
  await query.fill("")
  await query.fill("quantum")
  await expect(tool.getByText("No notes match")).toBeVisible()
})
