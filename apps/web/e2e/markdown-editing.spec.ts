import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

async function openFile(page: Page, path: string, text: string) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown"],
    }),
    [path]: text,
  })
  await openBrowserVault(page)
  const name = path.replace(/\.(md|typ)$/, "")
  await sidebar(page).getByRole("button", { name, exact: true }).click()
}

async function openNote(page: Page, text: string): Promise<Locator> {
  await openFile(page, "Home.md", text)
  const content = page.locator("[data-code-editor] .cm-content").first()
  await expect(content.locator(".cm-line").first()).toBeVisible()
  return content
}

const file = (page: Page, path = "Home.md") =>
  expect.poll(() => readBrowserVault(page, path))

const height = async (locator: Locator) =>
  (await locator.boundingBox())?.height ?? NaN

test("display maths is a centred block wherever its $$ are, and the note goes on after it", async ({
  page,
}) => {
  const content = await openNote(
    page,
    "Start\n\n$$\\begin{array}{c}\na\n\\end{array}$$\n\nafter **bold**\n\n$$\\frac{1}{2}$$\n\nIn a line $$x$$ too, unlike $y$.\n\n$$z\n\nlast **strong** one\n",
  )
  const maths = content.locator(".rocky-display-math")
  await expect(maths).toHaveCount(3)
  await expect(content.locator(".katex")).toHaveCount(4)
  await expect(content.locator(".katex-error")).toHaveCount(0)
  await expect(content).not.toContainText("**")
  await expect(content).toContainText("last strong one")
  // Centred in the note's width.
  const [block, formula] = await Promise.all([
    maths.nth(1).boundingBox(),
    maths.nth(1).locator(".katex-html").boundingBox(),
  ])
  expect(block!.width).toBeGreaterThan(300)
  expect(formula!.x + formula!.width / 2).toBeCloseTo(
    block!.x + block!.width / 2,
    -1,
  )
  // Nothing else takes a line beside the formula.
  const line = content.locator(".cm-line", { has: page.locator(".mfrac") })
  expect(await height(line)).toBeLessThan((await height(maths.nth(1))) + 4)
})

test("the arrow keys go into a display formula and show its source", async ({
  page,
}) => {
  const content = await openNote(page, "One\n\n$$\nx\n$$\n\nTwo\n")
  await expect(content.locator(".rocky-display-math")).toHaveCount(1)
  await content.getByText("One").click()
  await page.keyboard.press("ArrowDown")
  await expect(content).not.toContainText("$$")
  await page.keyboard.press("ArrowDown")
  await expect(content).toContainText("$$")

  await content.getByText("Two").click()
  await expect(content).not.toContainText("$$")
  await page.keyboard.press("ArrowUp")
  await page.keyboard.press("ArrowUp")
  await expect(content).toContainText("$$")
})

test("the arrow keys pass over a formula that is folded away", async ({
  page,
}) => {
  const content = await openNote(
    page,
    "One\n> [!note]- T\n> $$\n> x\n> $$\n\nTwo\n",
  )
  await content.getByText("One").click()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.type("X")
  await file(page).toBe("One\n> [!note]- T\n> $$\n> x\n> $$\nX\nTwo\n")
})

test("a display formula in a callout is inside its box", async ({ page }) => {
  const content = await openNote(
    page,
    "Top\n\n> [!note] T\n> $$\n> y\n> $$\n\nAfter\n",
  )
  const box = content.locator(".callout")
  await expect(box.locator(".rocky-display-math")).toBeVisible()
  const [outer, inner] = await Promise.all([
    box.boundingBox(),
    box.locator(".rocky-display-math").boundingBox(),
  ])
  expect(inner!.x).toBeGreaterThan(outer!.x)
  expect(inner!.y + inner!.height).toBeLessThan(outer!.y + outer!.height + 1)
  await expect(box).not.toContainText("$")
})

for (const [name, eol] of [
  ["Unix", "\n"],
  ["Windows", "\r\n"],
] as const) {
  const lines = (text: string) => text.replaceAll("\n", eol)

  test(`Enter goes on with a list and leaves it, with ${name} line breaks`, async ({
    page,
  }) => {
    const content = await openNote(page, lines("- one\n\nEnd\n"))
    await content.getByText("one").click()
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    await page.keyboard.type("two")
    await page.keyboard.press("Enter")
    await page.keyboard.press("Enter")
    await page.keyboard.type("out")
    await file(page).toBe(lines("- one\n- two\nout\n\nEnd\n"))
  })

  test(`deleting an empty line keeps the cursor in place, with ${name} line breaks`, async ({
    page,
  }) => {
    const content = await openNote(page, lines("one\n\ntwo\nthree\nfour\n"))
    await content.getByText("one").click()
    await page.keyboard.press("Home")
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Control+Shift+K")
    await page.keyboard.type("X")
    await file(page).toBe(lines("one\nXtwo\nthree\nfour\n"))
  })
}

test("a Typst note keeps its Windows line breaks when typed in", async ({
  page,
}) => {
  const text = "= One\r\n\r\nTwo\r\n\r\nThree\r\n"
  await openFile(page, "Plan.typ", text)
  await page.getByRole("button", { name: "Source", exact: true }).click()
  const source = page.getByRole("textbox", { name: "Plan source" })
  await source.getByText("Two").click()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("more")
  await file(page, "Plan.typ").toBe(text.replace("Two", "Two\r\nmore"))
  await expect(source.locator(".cm-line")).toHaveCount(7)
})
