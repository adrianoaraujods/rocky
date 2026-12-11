import { openBrowserVault, seedBrowserVault } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("the search tool finds note content with context and opens a result", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "Journal.typ": "A MILESTONE reached\n",
    "Work/Plan.typ": "= Plan\nFirst milestone\n",
  })
  await openBrowserVault(page)

  await page.getByRole("tab", { name: "Search", exact: true }).click()
  const tool = page.getByRole("region", { name: "Search", exact: true })
  await tool.getByLabel("Search notes").fill("milestone")

  const plan = tool.getByRole("button", { name: /Plan.*First milestone/ })
  await expect(plan).toBeVisible()
  await expect(tool.getByText("Line 2", { exact: true })).toBeVisible()
  await expect(
    tool.getByRole("button", { name: /Journal.*A MILESTONE reached/ }),
  ).toBeVisible()
  await expect(tool.getByRole("button", { name: /Home/ })).toHaveCount(0)

  await plan.click()
  await expect(
    page.getByRole("tab", { name: "Plan", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
})
