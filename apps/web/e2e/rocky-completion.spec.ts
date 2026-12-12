/**
 * Completions inside `link("…")` destinations (issue #63, scheme-less per
 * ADR-0030): note names while a name is typed, and the note's headings once
 * the target carries a `#`.
 */
import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** The completion tooltip's list of options. */
function completions(page: Page) {
  return page.locator(".cm-tooltip-autocomplete")
}

test("typing a note name inside a link destination completes it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "Ideas.typ": "= Ideas\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("ControlOrMeta+End")
  // The quote closes itself, so the string is typed inside a pair.
  await page.keyboard.type('#link("Ide')

  // The note name is offered while it is typed (#63). Enter accepts the
  // highlighted option — but CodeMirror ignores keystrokes for its first
  // 75ms (interactionDelay), so settle before accepting.
  await expect(completions(page)).toContainText("Ideas")
  await page.waitForTimeout(150)
  await page.keyboard.press("Enter")

  // The chosen name is inserted; the autosave writes it to the vault.
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Ideas")')
})

test("typing # inside a link destination offers the note's headings", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "Ideas.typ": "= Intro <intro>\n= Details\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type('#link("Ideas#De')

  // The offer switches to the note's headings once the target carries a `#`
  // (#63): filtered here to the one matching what is typed.
  await expect(completions(page)).toContainText("Details")
  await expect(completions(page)).not.toContainText("intro")
  // Settle past CodeMirror's interactionDelay before accepting (see above).
  await page.waitForTimeout(150)
  await page.keyboard.press("Enter")

  // The heading's text is inserted; the autosave writes it to the vault.
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Ideas#Details")')
})
