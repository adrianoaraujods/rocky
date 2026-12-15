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
const IDEAS =
  "---\ntitle: Big Ideas\naliases: [Thoughts]\n---\n# Ideas\n\n## Big Plan {#plan}\n"

test("with the plugin on, .md files are notes: listed, flagged beside a .typ of the same name, shown with their frontmatter", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Ideas.md": IDEAS,
    "Dup.md": "# Dup\n",
    "Dup.typ": "= Dup\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)

  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  // Dup.md and Dup.typ share a note name, so each is flagged.
  await expect(
    tree.getByRole("img", { name: /Other notes are also named "Dup"/ }),
  ).toHaveCount(2)

  await tree.getByRole("button", { name: "Ideas", exact: true }).click()
  const editor = page.locator("[data-code-editor] .cm-content")
  await expect(editor).toContainText("title: Big Ideas")
  // The frontmatter shows as properties above the editor.
  const panel = page.getByRole("region", { name: "Properties" })
  await expect(panel.getByRole("textbox", { name: "title" })).toHaveValue(
    "Big Ideas",
  )

  // Editing a property writes the frontmatter, not a Typst header.
  await panel.getByRole("textbox", { name: "title" }).fill("Huge Ideas")
  await panel.getByRole("textbox", { name: "title" }).press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Ideas.md"))
    .toContain("---\ntitle: Huge Ideas\n")
})

test("a .md file is a plain file while the plugin is off, and a note once it is switched on", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.md": "# Ideas\n",
    "Home.typ": "= Home\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  await expect(
    tree.getByRole("button", { name: "Home", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toHaveCount(0)

  await tree.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("tab", { name: "Plugins" }).click()
  await settings.getByRole("switch", { name: "Markdown notes" }).check()
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain("markdown")
  await page.keyboard.press("Escape")

  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
})

test("Ctrl+K in a Markdown note writes a wikilink, and renaming the note rewrites Typst links, Markdown links and wikilinks", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Home.md": "Go: ",
    "Ideas.md": "# Ideas\n",
    "Typst.typ": '#link("Ideas.md")[to ideas]',
    "Mark.md": "[a](Ideas.md) and [[Ideas]]\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  await tree.getByRole("button", { name: "Home", exact: true }).click()

  const editor = page.locator("[data-code-editor] .cm-content")
  await editor.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.press("Control+k")
  const picker = page.getByRole("dialog", { name: "Link to a file" })
  await picker.getByLabel("Filter files").fill("Ideas")
  await picker.getByRole("button", { name: /Ideas/ }).first().click()
  // Ideas has a heading; the whole note is the first entry.
  await page
    .getByRole("dialog", { name: "Link to a heading in Ideas" })
    .getByRole("button", { name: "Whole note" })
    .click()
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe("Go: [[Ideas]]")

  await tree.getByRole("button", { name: "Rename Ideas" }).click()
  const field = tree.getByRole("textbox", { name: "New name for Ideas" })
  await field.fill("My Thoughts")
  await field.press("Enter")
  // The rewrite preview asks before changing the other notes.
  await page
    .getByRole("dialog", { name: "Update links?" })
    .getByRole("button", { name: "Update links", exact: true })
    .click({ timeout: 60_000 })

  await expect
    .poll(() => readBrowserVault(page, "Mark.md"))
    .toBe("[a](My%20Thoughts.md) and [[My Thoughts]]\n")
  await expect
    .poll(() => readBrowserVault(page, "Typst.typ"))
    .toBe('#link("My Thoughts")[to ideas]')
  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe("Go: [[My Thoughts]]")
})
