import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const NOTE = "/*---\ntitle: Ideas\n---*/\n= Ideas\n"

test("code files open with highlighting, save edits and take outside changes", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "src/main.rs": "fn main() {}\n",
    "todo.txt": "buy milk\n",
  })
  await openBrowserVault(page)
  await expandTree(page)

  await sidebar(page)
    .getByRole("button", { name: "main.rs", exact: true })
    .click()
  const editor = page.locator("[data-code-editor] .cm-content")
  await expect(editor).toContainText("fn main() {}")
  // The Rust grammar loads on demand; keywords then carry highlight classes.
  await expect(editor.locator(".tok-keyword").first()).toBeVisible()

  await editor.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.type("// edited")
  await expect
    .poll(() => readBrowserVault(page, "src/main.rs"))
    .toBe("fn main() {}\n// edited")

  // Plain text opens too, and follows a change made by another tool.
  await sidebar(page)
    .getByRole("button", { name: "todo.txt", exact: true })
    .click()
  await expect(editor).toContainText("buy milk")
  await seedBrowserVault(page, { "todo.txt": "buy milk\nand eggs\n" })
  await expect(editor).toContainText("and eggs")
})

test("a Typst note opens as raw source, header included, and edits reach its note tab", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Ideas.typ": NOTE })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Ideas", exact: true })
    .click()
  await expect(
    page.getByRole("tab", { name: "Ideas", exact: true }),
  ).toBeVisible()

  await page.keyboard.press("Control+p")
  await page.getByRole("button", { name: /Open note as source/ }).click()

  const source = page.locator("[data-code-editor] .cm-content")
  await expect(page.getByRole("tab", { name: "Ideas.typ" })).toBeVisible()
  await expect(source).toContainText("title: Ideas")
  await expect(source).toContainText("= Ideas")

  await source.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.type("Typed in the source.")
  await expect
    .poll(() => readBrowserVault(page, "Ideas.typ"))
    .toBe(`${NOTE}Typed in the source.`)

  // The note's own tab took the new text in place.
  await page.getByRole("tab", { name: "Ideas", exact: true }).click()
  await page
    .getByRole("group", { name: "View" })
    .getByRole("button", { name: "Source" })
    .click()
  await expect(
    page.getByRole("textbox", { name: "Ideas source" }),
  ).toContainText("Typed in the source.")
})
