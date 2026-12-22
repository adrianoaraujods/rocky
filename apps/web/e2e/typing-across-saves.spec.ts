import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("a note keeps rendering while it is typed and saved", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Example.typ": "" })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Example", exact: true })
    .click()

  const note = page.getByRole("article", { name: "Example", exact: true })
  await note.getByRole("textbox", { name: "Example source" }).click()

  await expect.poll(() => page.workers().length).toBeGreaterThan(0)

  // A crashed engine is replaced by a new worker, which hides the crash.
  let replaced = 0
  page.on("worker", () => replaced++)

  // Every save makes the engine forget the note's file; typing goes on after.
  let text = ""
  for (const typed of ["== asd\n", "asd\n", "\n", "\n", "ação"]) {
    await page.keyboard.type(typed)
    text += typed
    await expect.poll(() => readBrowserVault(page, "Example.typ")).toBe(text)
  }

  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Read", exact: true })
    .click()
  await expect(
    note.getByRole("figure", { name: "Rendered Typst" }),
  ).toHaveCount(3, { timeout: 60_000 })
  await expect(note.getByRole("alert")).toHaveCount(0)
  expect(replaced).toBe(0)
})
