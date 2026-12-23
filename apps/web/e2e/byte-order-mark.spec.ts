import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const MARK = "\uFEFF"

test("a byte order mark stays in the file and out of the editor", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["code", "markdown"],
    }),
    "Ideas.typ": `${MARK}= Big idea\n\n#include "Part.typ"\n\nLast milestone\n`,
    "Part.typ": `${MARK}/*---\nnote: "a /* b"\n---*/\n= Second idea\n`,
    "Twin.typ": '= Big idea\n\n#include "Bare.typ"\n\nLast\n',
    "Bare.typ": "= Second idea\n",
    "Plan.md": `${MARK}---\ntitle: The plan\n---\n# Big plan\n\nLast milestone\n`,
    "main.rs": `${MARK}fn main() {}\n`,
    "plain.rs": "fn plain() {}\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  const editor = page.locator(".cm-content:visible")

  // Typst compiles the first line, and an included note's, as without a mark.
  const headings = async (name: string) => {
    await tree.getByRole("treeitem", { name, exact: true }).click()
    const note = page.getByRole("article", { name, exact: true })
    const frames = note.getByRole("figure", { name: "Rendered Typst" })
    await expect(frames).toHaveCount(2, { timeout: 60_000 })
    await expect(note.locator(".cm-lint-marker-error")).toHaveCount(0)
    return [
      (await frames.nth(0).boundingBox())?.height,
      (await frames.nth(1).boundingBox())?.height,
    ]
  }
  expect(await headings("Ideas")).toEqual(await headings("Twin"))
  await tree.getByRole("treeitem", { name: "Ideas", exact: true }).click()
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })

  // A result opens at the match, and typing replaces it.
  await page.getByRole("tab", { name: "Search", exact: true }).click()
  const tool = page.getByRole("region", { name: "Search", exact: true })
  await tool.getByLabel("Search notes").fill("milestone")
  await tool.getByRole("button", { name: /Ideas.*Last milestone/ }).click()
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe("milestone")
  await page.keyboard.type("step")
  await expect
    .poll(() => readBrowserVault(page, "Ideas.typ"))
    .toBe(`${MARK}= Big idea\n\n#include "Part.typ"\n\nLast step\n`)

  // Neither editor of a note shows it, and Markdown is no different.
  await ideas.getByRole("button", { name: "Source", exact: true }).click()
  const source = ideas.getByRole("textbox", { name: "Ideas source" })
  await expect(source).toContainText("Last step")
  // Matchers of text leave the mark out themselves.
  expect(await source.textContent()).toMatch(/^=/)
  await page.getByRole("tab", { name: "Files", exact: true }).click()
  for (const [row, path, start] of [
    ["Plan", "Plan.md", "---\ntitle: The plan\n---\n# Big plan\n"],
    ["main.rs", "main.rs", "fn main() {}\n"],
  ] as const) {
    await tree.getByRole("treeitem", { name: row, exact: true }).click()
    await editor.last().click()
    expect(await editor.last().textContent()).not.toContain(MARK)
    await page.keyboard.press("ControlOrMeta+End")
    await page.keyboard.type("done")
    await expect.poll(() => readBrowserVault(page, path)).toMatch(/done$/)
    const saved = await readBrowserVault(page, path)
    expect(saved?.startsWith(MARK + start), path).toBe(true)
  }

  await tree.getByRole("treeitem", { name: "plain.rs", exact: true }).click()
  await editor.last().click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("done")
  await expect
    .poll(() => readBrowserVault(page, "plain.rs"))
    .toBe("fn plain() {}\ndone")
})
