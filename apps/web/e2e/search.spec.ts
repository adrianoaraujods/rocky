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

test("the search tool is worked from the keyboard, marks the match and keeps up with edits", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "a milestone\n",
    "Beta.typ": "the second milestone\n",
  })
  await openBrowserVault(page)
  await page.getByRole("tab", { name: "Search", exact: true }).click()
  const tool = page.getByRole("region", { name: "Search", exact: true })
  const query = tool.getByLabel("Search notes")
  await expect(tool.getByText("Search the content of every note")).toBeVisible()

  await query.pressSequentially("miles")
  const beta = tool.getByRole("button", { name: /Beta/ })
  await expect(beta.locator("mark")).toHaveText("miles")
  await expect(tool.getByText("2 lines in 2 files")).toBeVisible()

  await query.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(beta).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("tab", { name: "Beta", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
  // The open note is marked among the results.
  await expect(beta).toHaveAttribute("aria-current", "true")

  // An edit that is saved changes the results without typing again.
  const note = page.getByRole("article", { name: "Beta", exact: true })
  await note.getByRole("button", { name: "Source", exact: true }).click()
  await note.getByRole("textbox", { name: "Beta source" }).fill("nothing\n")
  await expect(beta).toHaveCount(0)
  await expect(tool.getByText("1 line in 1 file")).toBeVisible()
})
