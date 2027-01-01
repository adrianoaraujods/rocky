import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { pdfWithPages } from "./pdf-file.ts"

// Opening a vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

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
  await page.getByRole("button", { name: "Workspace settings" }).click()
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
  // At the page of the match.
  await expect(page.getByRole("spinbutton", { name: "Page" })).toHaveValue("2")
  await expect(
    page.locator("[data-pdf-page='2'] .textLayer span").first(),
  ).toBeInViewport()

  // Turning it off removes the text from the index and from disk.
  await page.getByRole("tab", { name: "Files", exact: true }).click()
  await page.getByRole("button", { name: "Workspace settings" }).click()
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
