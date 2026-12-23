import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** The tree row of the entry at `path`: what a drag picks up or drops on. */
function row(page: Page, path: string) {
  return sidebar(page).locator(`[data-path="${path}"]`)
}

test("dragging a tree item into the editor inserts a link to it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "A/Ideas.typ": "= A\n",
    "Work/Ideas.typ": "= W\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const source = page.getByRole("textbox", { name: "Home source" })
  await row(page, "Work/Ideas.typ").dragTo(source)

  // The name Ideas is ambiguous here, so the target is a path form rather
  // than the bare name (ADR-0021); with no selection, the link text is the
  // note's name. The drop is asynchronous, so the vault is polled.
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("Work/Ideas")[Ideas]')
})

test("pasting a URL over a selection wraps it in a link", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Home.typ": "Welcome home" })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()

  const source = page.getByRole("textbox", { name: "Home source" })
  await source.focus()
  await page.keyboard.press("Control+a")
  // The clipboard is what a paste would carry: browsers give tests no way
  // to write the system clipboard, so the event brings its own data.
  await source.evaluate((element) => {
    const data = new DataTransfer()
    data.setData("text/plain", "https://rocky.md")
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(event, "clipboardData", { value: data })
    element.dispatchEvent(event)
  })

  // The selection became the link's text; the edit saves on its own, so
  // the vault is polled.
  await expect
    .poll(() => readBrowserVault(page, "Home.typ"))
    .toContain('#link("https://rocky.md")[Welcome home]')
})
