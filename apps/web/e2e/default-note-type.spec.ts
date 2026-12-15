import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "markdown"] })

test("the workspace setting decides what New note creates, and New Typst/Markdown note ignore it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON })
  await openBrowserVault(page)
  const tree = sidebar(page)

  // Typst by default.
  await tree.getByRole("button", { name: "New note", exact: true }).click()
  await tree.getByLabel("Note name").fill("First")
  await page.keyboard.press("Enter")
  await expect.poll(() => readBrowserVault(page, "First.typ")).toBe("")

  // Pick Markdown in the workspace settings.
  await tree.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByLabel("Markdown", { exact: true }).check()
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain('"defaultNoteType": "markdown"')
  await page.keyboard.press("Escape")

  await tree.getByRole("button", { name: "New note", exact: true }).click()
  await tree.getByLabel("Note name").fill("Second")
  await page.keyboard.press("Enter")
  await expect.poll(() => readBrowserVault(page, "Second.md")).toBe("")
  // A Markdown note opens in the code editor.
  await expect(page.locator("[data-code-editor] .cm-content")).toBeVisible()

  // The explicit commands, from the tree and from the palette.
  await tree
    .getByRole("button", { name: "New Typst note", exact: true })
    .click()
  await tree.getByLabel("Typst note name").fill("Third")
  await page.keyboard.press("Enter")
  await expect.poll(() => readBrowserVault(page, "Third.typ")).toBe("")

  await page.keyboard.press("Control+p")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await palette.getByLabel("Filter commands").fill("new markdown")
  await palette.getByRole("button", { name: /New Markdown note/ }).click()
  await expect(palette).toHaveCount(0)
  await tree.getByLabel("Markdown note name").fill("Fourth")
  await page.keyboard.press("Enter")
  await expect.poll(() => readBrowserVault(page, "Fourth.md")).toBe("")
})

test("with the Markdown plugin off, Typst is the default and only type", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code"],
      defaultNoteType: "markdown",
    }),
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  await expect(
    tree.getByRole("button", { name: /New Markdown note/ }),
  ).toHaveCount(0)
  await expect(
    tree.getByRole("button", { name: /New Typst note/ }),
  ).toHaveCount(0)
  await tree.getByRole("button", { name: "New note", exact: true }).click()
  await tree.getByLabel("Note name").fill("Only")
  await page.keyboard.press("Enter")
  await expect.poll(() => readBrowserVault(page, "Only.typ")).toBe("")

  await tree.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await expect(settings.getByText("Default note type")).toHaveCount(0)
})
