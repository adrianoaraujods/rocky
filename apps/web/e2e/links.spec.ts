import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("scheme-less links open their target, with back and forward, and flag ambiguous and missing ones", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": [
      '#link("Ideas")[to ideas]',
      "",
      '#link("Dup")[to dup]',
      "",
      '#link("Nowhere")[to nowhere]',
      "",
    ].join("\n"),
    "Ideas.typ": "= Ideas\n\nSome ideas.\n",
    "A/Dup.typ": "= Dup in A\n",
    "B/Dup.typ": "= Dup in B\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const home = page.getByRole("article", { name: "Home", exact: true })
  const chip = (name: string) => home.getByRole("link", { name, exact: true })

  await expect(chip("Ideas")).toHaveAttribute("data-link-state", "resolved", {
    timeout: 60_000,
  })
  await expect(chip("Dup")).toHaveAttribute("data-link-state", "ambiguous")
  await expect(chip("Nowhere")).toHaveAttribute("data-link-state", "missing")

  // An ambiguous chip lists its candidates and opens the chosen one.
  await chip("Dup").click()
  const candidates = page.getByRole("list", { name: "Link candidates" })
  await expect(candidates.getByRole("button")).toHaveCount(2)
  await candidates.getByRole("button", { name: "A/Dup.typ" }).click()
  await expect(
    page.getByRole("article", { name: "Dup", exact: true }),
  ).toBeVisible({ timeout: 60_000 })

  // Back to Home, then through a resolved chip, then back and forward.
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await expect(home).toBeVisible()
  await chip("Ideas").click()
  const ideas = page.getByRole("article", { name: "Ideas", exact: true })
  await expect(ideas).toBeVisible({ timeout: 60_000 })
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await expect(home).toBeVisible()
  await page.getByRole("button", { name: "Forward", exact: true }).click()
  await expect(ideas).toBeVisible()
})

test("a heading link opens its note and scrolls to the heading", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#link("Long#target")[to target]\n',
    "Long.typ": [
      "= Top",
      "",
      ...Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`),
      "",
      "= Target <target>",
      "",
      "After the jump.",
      "",
    ].join("\n"),
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const home = page.getByRole("article", { name: "Home", exact: true })
  const chip = home.getByRole("link", { name: "Long#target", exact: true })
  await expect(chip).toHaveAttribute("data-link-state", "resolved", {
    timeout: 60_000,
  })

  await chip.click()

  await expect(
    page.getByRole("article", { name: "Long", exact: true }),
  ).toBeVisible({ timeout: 60_000 })
  await expect(
    page.locator(".cm-line", { hasText: "Target" }).last(),
  ).toBeInViewport()
})
