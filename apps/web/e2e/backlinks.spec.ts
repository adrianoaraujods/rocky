import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("the backlinks tool lists the notes linking to the focused note, and opens one on click", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#link("Ideas")[to ideas]\n',
    "Ideas.typ": "= Ideas\n\nSome ideas.\n",
    "Plan.typ": '#link("Ideas")[to ideas]\n',
  })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Ideas", exact: true })
    .click()
  await expect(
    page.getByRole("article", { name: "Ideas", exact: true }),
  ).toBeVisible({ timeout: 60_000 })

  // The tool is a tab in the sidebar's tool rail; picking it shows the
  // notes that link to the focused one.
  await page.getByRole("tab", { name: "Backlinks" }).click()
  const tool = page.getByRole("region", { name: "Backlinks" })
  await expect(
    tool.getByRole("button", { name: "Home", exact: true }),
  ).toBeVisible()
  await expect(
    tool.getByRole("button", { name: "Plan", exact: true }),
  ).toBeVisible()

  // Clicking a linking note opens it, as following a link does.
  await tool.getByRole("button", { name: "Home", exact: true }).click()
  await expect(
    page.getByRole("article", { name: "Home", exact: true }),
  ).toBeVisible({ timeout: 60_000 })

  // The tool follows the focused note: Home has no backlinks.
  await expect(tool.getByText("No notes link here.")).toBeVisible()

  // Both kinds of link are one list to the keyboard.
  await page.getByRole("button", { name: "Back", exact: true }).click()
  const home = tool.getByRole("button", { name: "Home", exact: true })
  await home.focus()
  await page.keyboard.press("ArrowDown")
  await expect(
    tool.getByRole("button", { name: "Plan", exact: true }),
  ).toBeFocused()
})
