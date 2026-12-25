import type { Page } from "@playwright/test"

import { readBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

async function openFresh(page: Page) {
  await page.goto("/")
  const serverVault = process.env.ROCKY_SERVER_E2E_VAULT
  if (serverVault) {
    // The server journeys sign in through the shared helper, which also
    // dismisses the profile dialog; this spec wants it, so open by hand.
    await expect(
      page.getByRole("button", { name: /^(Sign in|Open server vault)$/ }),
    ).toBeVisible()
    const password = page.getByLabel("Password")
    if (await password.isVisible()) {
      await password.fill(process.env.ROCKY_E2E_PASSWORD ?? "rocky-e2e-only")
      await page.getByRole("button", { name: "Sign in" }).click()
    }
    await page.getByRole("button", { name: "Open server vault" }).click()
  } else {
    await page.getByRole("button", { name: "Open browser vault" }).click()
  }
}

test("a vault opened for the first time offers profiles; developing with agents turns Markdown on", async ({
  page,
}) => {
  await openFresh(page)
  const dialog = page.getByRole("dialog", { name: "Choose a profile" })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("Writing")
  await dialog.getByRole("button", { name: /Developing with agents/ }).click()
  await expect(dialog).toHaveCount(0)

  // Ordinary settings were written, with no mention of the profile.
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain('"defaultNoteType": "markdown"')
  const written = (await readBrowserVault(page, ".rocky/settings.json")) ?? ""
  expect(JSON.parse(written).enabledPlugins).toContain("markdown")
  expect(written.toLowerCase()).not.toContain("profile")

  // The first thing New file offers is now a Markdown note.
  const tree = sidebar(page)
  await tree.getByRole("button", { name: "New file" }).click()
  await page.getByRole("menuitem").first().click()
  await tree.getByLabel("Markdown note name").fill("Agent notes")
  await page.keyboard.press("Enter")
  await expect.poll(() => readBrowserVault(page, "Agent notes.md")).toBe("")

  // Everything the profile wrote can be changed in the settings.
  await page.getByRole("button", { name: "Workspace settings" }).click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByLabel("Typst", { exact: true }).check()
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain('"defaultNoteType": "typst"')
  await page.keyboard.press("Escape")

  // The vault has settings now, so it is not asked again.
  if (process.env.ROCKY_SERVER_E2E_VAULT) await openFresh(page)
  else await page.reload()
  await expect(tree.getByRole("button", { name: "New file" })).toBeVisible()
  await expect(dialog).toHaveCount(0)
})

test("writing starts with Typst notes and Markdown off", async ({ page }) => {
  await openFresh(page)
  const dialog = page.getByRole("dialog", { name: "Choose a profile" })
  await dialog.getByRole("button", { name: /Writing/ }).click()

  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain('"defaultNoteType": "typst"')
  const written = (await readBrowserVault(page, ".rocky/settings.json")) ?? ""
  expect(JSON.parse(written).enabledPlugins).not.toContain("markdown")
})

test("a vault that already has settings is not offered a profile", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({ ignore: [] }),
  })
  await openFresh(page)
  await expect(sidebar(page)).toBeVisible()
  await expect(
    page.getByRole("dialog", { name: "Choose a profile" }),
  ).toHaveCount(0)
})

test("a first vault can be set up from the keyboard, or the profile skipped", async ({
  page,
}) => {
  await openFresh(page)
  const dialog = page.getByRole("dialog", { name: "Choose a profile" })
  await expect(dialog.getByRole("button", { name: /Writing/ })).toBeFocused()
  await dialog
    .getByRole("button", { name: "Skip and keep the defaults" })
    .click()
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .not.toBeNull()
})
