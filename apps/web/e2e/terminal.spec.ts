import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

// Terminals are a desktop feature (issue #99): the web build has no shell to
// run, even in a vault whose settings turned the Terminal plugin on (a
// synced desktop vault, or the "developing with agents" profile).
test("the web offers no terminal, even where the vault turned the plugin on", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "pdf", "terminal"],
    }),
    "Ideas.typ": "/*---\ntitle: Ideas\n---*/\n= Ideas\n",
  })
  await openBrowserVault(page)

  await page.keyboard.press("Control+p")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await expect(
    palette.getByRole("button", { name: /Quick open/ }),
  ).toBeVisible()
  await expect(palette.getByRole("button", { name: /terminal/i })).toHaveCount(
    0,
  )
  await page.keyboard.press("Escape")

  // The shortcut does nothing either.
  await page.keyboard.press("Control+Shift+t")
  await expect(page.getByRole("tab", { name: /Terminal/ })).toHaveCount(0)

  // The plugins tab lists it as a desktop plugin that cannot be turned on.
  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  await settings.getByRole("tab", { name: "Plugins" }).click()
  await expect(
    settings.getByRole("switch", { name: "Terminal" }),
  ).toBeDisabled()
})
