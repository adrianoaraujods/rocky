import { openBrowserVault, seedBrowserVault } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

test("Ctrl+O finds a note by name, title and alias and opens it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home",
    "Ideas.typ":
      "/*---\ntitle: Project Ideas\naliases:\n  - Brainstorm\n---*/\n= Ideas\n",
  })
  await openBrowserVault(page)

  await page.keyboard.press("Control+o")
  const quickOpen = page.getByRole("dialog", { name: "Quick open" })
  await expect(quickOpen).toBeVisible()
  const filter = quickOpen.getByLabel("Filter notes")
  const ideas = quickOpen.getByRole("button", { name: /Project Ideas/ })

  await filter.fill("Ideas")
  await expect(ideas).toBeVisible()
  await filter.fill("Project Ideas")
  await expect(ideas).toBeVisible()
  await filter.fill("Brainstorm")
  await expect(ideas).toBeVisible()
  await page.keyboard.press("Enter")

  await expect(quickOpen).toHaveCount(0)
  await expect(
    page.getByRole("tab", { name: "Ideas", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
})

test("Ctrl+P overrides Print and runs an app command", async ({ page }) => {
  await page.goto("/")
  await openBrowserVault(page)
  await page.evaluate(() => {
    window.addEventListener("keydown", (event) => {
      if (event.key.toLowerCase() === "p" && event.ctrlKey) {
        document.documentElement.dataset.printShortcutPrevented = String(
          event.defaultPrevented,
        )
      }
    })
  })

  await page.keyboard.press("Control+p")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await expect(palette).toBeVisible()
  await expect
    .poll(() =>
      page.locator("html").getAttribute("data-print-shortcut-prevented"),
    )
    .toBe("true")

  await palette.getByLabel("Filter commands").fill("dark theme")
  await page.keyboard.press("Enter")
  await expect(palette).toHaveCount(0)
  await expect(page.locator("html")).toHaveClass(/dark/)
})
