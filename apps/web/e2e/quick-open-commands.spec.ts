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
    // The app lets nothing after it hear its shortcuts.
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key.toLowerCase() !== "p" || !event.ctrlKey) return
        setTimeout(() => {
          document.documentElement.dataset.printShortcutPrevented = String(
            event.defaultPrevented,
          )
        })
      },
      true,
    )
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

test("the pickers are ready to type in, stay put, and rank the best match first", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Explanation.typ": "x",
    "Plan.typ": "x",
    "Work plan.typ": "x",
    ...Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`More/Note ${i}.typ`, "x"]),
    ),
  })
  await openBrowserVault(page)

  await page.keyboard.press("Control+o")
  const quickOpen = page.getByRole("dialog", { name: "Quick open" })
  const filter = quickOpen.getByLabel("Filter notes")
  await expect(filter).toBeFocused()
  // Opened from the keyboard, so nothing on it moves or fades.
  expect(
    await quickOpen.evaluate((dialog) => dialog.getAnimations().length),
  ).toBe(0)
  await expect(quickOpen).toHaveCSS("opacity", "1")

  // The highlighted note stays in view on the way down, and wraps around.
  const highlighted = quickOpen.locator("[aria-current=true]")
  await expect(quickOpen.getByRole("listitem")).toHaveCount(43)
  for (let i = 0; i < 25; i++) await page.keyboard.press("ArrowDown")
  await expect(highlighted).toBeInViewport({ ratio: 1 })
  const top = await filter.boundingBox()
  await page.keyboard.press("PageDown")
  await expect(highlighted).toBeInViewport({ ratio: 1 })

  // Typing goes to the filter without a click; the best match comes first.
  await page.keyboard.type("plan")
  await expect(quickOpen.getByRole("listitem")).toHaveCount(3)
  await expect(highlighted).toContainText("Plan.typ")
  await expect(highlighted.locator("mark").first()).toHaveText("Plan")
  expect(await filter.boundingBox()).toEqual(top)
  await page.keyboard.press("ArrowUp")
  await expect(highlighted).toContainText("Explanation")

  await filter.fill("nothing like it")
  await expect(quickOpen).toContainText("No notes match “nothing like it”")
  await filter.fill("plan")
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("tab", { name: "Plan", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
})
