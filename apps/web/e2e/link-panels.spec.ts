import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { splitWithTab } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("Ctrl+click on a link chip opens its target in a tab of its own, in the same panel", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": ['#link("Ideas")[to ideas]', ""].join("\n"),
    "Ideas.typ": "= Ideas\n\nSome ideas.\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const home = page.getByRole("article", { name: "Home", exact: true })
  const chip = home.getByRole("link", { name: "Ideas", exact: true })
  await expect(chip).toHaveAttribute("data-link-state", "resolved", {
    timeout: 60_000,
  })

  await chip.click({ modifiers: ["Control"] })
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })
  await expect(ideas).toBeVisible({ timeout: 60_000 })
  const panels = page.getByRole("region", { name: /^Panel \d+$/ })
  await expect(panels).toHaveCount(1)
  await expect(panels.getByRole("tab")).toHaveText(["Home", "Ideas"])

  // Once the note is open in another panel, the same click focuses it there.
  await splitWithTab(page, "Ideas")
  await panels.first().getByRole("tab", { name: "Home" }).click()
  await expect(panels.nth(1)).not.toHaveAttribute("data-focused", "true")
  await chip.click({ modifiers: ["Control"] })
  await expect(panels.nth(1)).toHaveAttribute("data-focused", "true")
  await expect(panels).toHaveCount(2)
  await expect(panels.first().getByRole("tab")).toHaveText(["Home"])
})

test("hovering a link chip previews its target note in a tooltip", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": ['#link("Ideas")[to ideas]', ""].join("\n"),
    "Ideas.typ": "= Ideas\n\nSome ideas.\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const home = page.getByRole("article", { name: "Home", exact: true })
  const chip = home.getByRole("link", { name: "Ideas", exact: true })
  await expect(chip).toHaveAttribute("data-link-state", "resolved", {
    timeout: 60_000,
  })

  // Hovering the chip previews the target note's source in a tooltip.
  await chip.hover()
  const tooltip = page.getByRole("tooltip")
  await expect(tooltip).toContainText("Some ideas.", { timeout: 60_000 })

  // Moving the mouse away hides it again.
  await page.mouse.move(0, 0)
  await expect(tooltip).toHaveCount(0)
})
