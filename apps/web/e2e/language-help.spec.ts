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

// The sample note's `#table(...)` block (see live-preview.spec.ts).
const table = 8

/** Opens the `#table(...)` block, leaving the cursor at its end. */
async function openTable(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await expect(frames(page).first()).toBeVisible({ timeout: 60_000 })
  await frames(page).nth(table).click()
  await expect(
    note(page).locator(".cm-line", { hasText: "#table(" }),
  ).toBeVisible()
}

test("the open block's source is syntax-highlighted", async ({ page }) => {
  await openTable(page)

  await expect(
    note(page).locator(".typ-func", { hasText: /^table$/ }),
  ).toBeVisible()
  await expect(
    note(page).locator(".typ-strong", { hasText: "*Milestone*" }),
  ).toBeVisible()
})

test("autocomplete suggests Typst functions, then their parameters", async ({
  page,
}) => {
  await openTable(page)

  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await page.keyboard.type("#tex")
  const textFunction = page.getByRole("option", { name: /^text\b/ })
  await expect(textFunction).toBeVisible({ timeout: 15_000 })

  await textFunction.click()
  // The function goes in with its argument list, the cursor inside it, where
  // the function's parameters are offered.
  await expect(
    note(page).locator(".cm-line", { hasText: /^#text\(\)$/ }),
  ).toBeVisible()
  await expect(page.getByRole("option", { name: /^size\b/ })).toBeVisible({
    timeout: 15_000,
  })
})

test("hovering a function shows its documentation", async ({ page }) => {
  await openTable(page)

  await note(page)
    .locator(".typ-func", { hasText: /^table$/ })
    .hover()

  const tooltip = page.locator(".cm-tooltip-hover")
  await expect(tooltip).toBeVisible({ timeout: 15_000 })
  await expect(tooltip).toContainText(/table/i)
})

test("compile errors appear inline where they are", async ({ page }) => {
  await openTable(page)

  await page.keyboard.type(" #nope")

  const error = note(page).locator(".cm-lintRange-error")
  await expect(error).toHaveText("nope", { timeout: 15_000 })
  await expect(
    note(page).locator(".cm-gutter-lint .cm-lint-marker-error"),
  ).toHaveAttribute("aria-label", /unknown variable: nope/)

  // Hovering the mark explains the error.
  await error.hover()
  await expect(page.locator(".cm-tooltip-lint")).toContainText(
    "unknown variable",
  )

  // Fixing the source clears it.
  for (let i = 0; i < " #nope".length; i++)
    await page.keyboard.press("Backspace")
  await expect(error).toHaveCount(0, { timeout: 15_000 })
})
