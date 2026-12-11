import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("Ctrl+click on a link chip opens its target in a panel beside the current one", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": ['#link("rocky:Ideas")[to ideas]', ""].join("\n"),
    "Ideas.typ": "= Ideas\n\nSome ideas.\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const home = page.getByRole("article", { name: "Home", exact: true })
  const chip = home.getByRole("link", { name: "Ideas", exact: true })
  await expect(chip).toHaveAttribute("data-link-state", "resolved", {
    timeout: 60_000,
  })

  // A Ctrl+click opens Ideas in a fresh panel beside Home's panel, and
  // focuses that panel.
  await chip.click({ modifiers: ["Control"] })
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })
  await expect(ideas).toBeVisible({ timeout: 60_000 })
  const second = page.getByRole("region", { name: "Panel 2", exact: true })
  await expect(second).toBeVisible()
  await expect(second).toHaveAttribute("data-focused", "true")
  // Home keeps its panel.
  await expect(home).toBeVisible()

  // Ctrl+clicking the same chip again focuses the panel the note is open
  // in, instead of splitting again.
  await chip.click({ modifiers: ["Control"] })
  await expect(
    page.getByRole("region", { name: "Panel 3", exact: true }),
  ).toHaveCount(0)
  await expect(ideas).toBeVisible()
  await expect(second).toHaveAttribute("data-focused", "true")
})

test("hovering a link chip previews its target note in a tooltip", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": ['#link("rocky:Ideas")[to ideas]', ""].join("\n"),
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
