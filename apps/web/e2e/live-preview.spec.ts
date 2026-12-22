import type { Locator, Page } from "@playwright/test"

import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(90_000)

function note(page: Page): Locator {
  return page.getByRole("article", { name: "Welcome to Rocky" })
}

function frames(page: Page): Locator {
  return note(page).getByRole("figure", { name: "Rendered Typst" })
}

/** A source line shown while its block is open. */
function sourceLine(page: Page, text: string): Locator {
  return note(page).locator(".cm-line", { hasText: text })
}

async function open(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await expect(frames(page).first()).toBeVisible({ timeout: 60_000 })
}

/** Top of every frame on screen, in document order. */
async function frameTops(page: Page): Promise<number[]> {
  return frames(page).evaluateAll((all) =>
    all.map((frame) => frame.getBoundingClientRect().top),
  )
}

// The sample note's frames, in order: the title, the two lines of the first
// paragraph, a heading, three list items, an equation, a table, a code block
// and a quote.
const firstParagraph = 1
const heading = 3
const equation = 7

test("the block under the cursor shows its source; the rest stay rendered", async ({
  page,
}) => {
  await open(page)
  const count = await frames(page).count()

  await frames(page).nth(firstParagraph).click()

  await expect(frames(page)).toHaveCount(count - 1)
  await expect(sourceLine(page, "Rocky keeps your notes")).toBeVisible()
  await expect(sourceLine(page, "Rocky keeps your notes")).toContainText(
    "*Typst*",
  )
})

for (const [name, index] of [
  ["a paragraph", firstParagraph],
  ["a heading", heading],
  ["an equation", equation],
] as const) {
  test(`opening ${name} keeps the frame's height, so the page does not jump`, async ({
    page,
  }) => {
    await open(page)
    const before = await frameTops(page)
    const frame = frames(page).nth(index)
    const box = await frame.boundingBox()
    if (!box) throw new Error("The frame has no box")

    await frame.click()
    await expect(frames(page)).toHaveCount(before.length - 1)

    // The open block takes the frame's place and height...
    const lines = await note(page)
      .locator(".typst-active-block")
      .evaluateAll((all) => all.map((line) => line.getBoundingClientRect()))
    const top = Math.min(...lines.map((rect) => rect.top))
    const bottom = Math.max(...lines.map((rect) => rect.bottom))
    expect(Math.abs(top - box.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(bottom - top - box.height)).toBeLessThanOrEqual(1)

    // ...so every other frame stays where it was.
    const after = await frameTops(page)
    const expected = before.toSpliced(index, 1)
    expect(after).toHaveLength(expected.length)
    for (const [i, frameTop] of after.entries())
      expect(Math.abs(frameTop - expected[i]!)).toBeLessThanOrEqual(1)
  })
}

test("typing redraws only the block being edited", async ({ page }) => {
  await open(page)
  // Tag every frame's DOM node; a redrawn frame is a new, untagged node.
  await frames(page).evaluateAll((all) => {
    for (const frame of all) frame.setAttribute("data-test-original", "")
  })
  const count = await frames(page).count()

  await frames(page).nth(firstParagraph).click()
  await page.keyboard.type(" More words.")
  await expect(sourceLine(page, "More words.")).toBeVisible()
  // Other frames stay put while the edited block is open.
  await expect(frames(page)).toHaveCount(count - 1)

  // Leaving the editor renders the edited block again, with the new words.
  await page.getByRole("region", { name: "Ribbon" }).click()
  await expect(frames(page)).toHaveCount(count)
  const redrawn = note(page).locator(
    "[data-typst-frame]:not([data-test-original])",
  )
  await expect(redrawn).toHaveCount(1, { timeout: 30_000 })
  await expect(frames(page).nth(firstParagraph)).not.toHaveAttribute(
    "data-test-original",
  )
})
