import type { Locator, Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const SETTINGS = JSON.stringify({
  enabledPlugins: ["image", "code", "markdown", "excalidraw"],
})

const LONG = "a-key-far-too-long-to-fit-beside-its-value-in-any-panel"
const YAML = `title: Trip
due: 2026-12-30
start: 2026-12-30T14:30
code: "5"
rating: 5
done: false
people: [Ana, Bo]
up: "[[Ideas]]"
size: { width: 5 }
${LONG}:
`
const ICONS = [
  "Title",
  "Date",
  "Date & time",
  "Text",
  "Number",
  "Checkbox",
  "List",
  "Link",
  "Nested values",
  "Text",
]

async function open(page: Page, files: Record<string, string>, name: string) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": SETTINGS, ...files })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name, exact: true }).click()
}

const iconsOf = (panel: Locator) =>
  panel
    .getByRole("img")
    .evaluateAll((icons) =>
      icons.map((icon) => icon.getAttribute("aria-label")),
    )

/** Where each icon, key and field of the panel is. */
const places = (panel: Locator) =>
  panel.locator("[data-property]").evaluateAll((rows) =>
    rows.map((row) =>
      ["dt > :first-child", "dt > :last-child", "dd > div"].map((part) => {
        const box = row.querySelector(part)?.getBoundingClientRect()
        if (!box) throw new Error(`a row has no ${part}`)
        return { x: box.x, y: box.y, width: box.width }
      }),
    ),
  )

for (const [type, name, text] of [
  ["Typst", "Trip", `/*---\n${YAML}---*/\n= Trip\n`],
  ["Markdown", "Trip", `---\n${YAML}---\n# Trip\n`],
] as const)
  test(`each property of a ${type} note has the icon of what it holds, and the keys line up`, async ({
    page,
  }) => {
    const file = type === "Typst" ? "Trip.typ" : "Trip.md"
    await open(page, { [file]: text }, name)
    const panel = page.getByRole("region", { name: "Properties" })
    await expect(panel.getByRole("combobox", { name: "due" })).toBeVisible()
    expect(await iconsOf(panel)).toEqual(ICONS)

    for (const width of [1280, 300]) {
      await page.setViewportSize({ width, height: 800 })
      // Beside the value in a wide panel, over it in a narrow one.
      await expect
        .poll(async () => {
          const [[icon, , field] = []] = await places(panel)
          return icon && field && field.x > icon.x + 20
        })
        .toBe(width === 1280)
      const before = await places(panel)
      for (const part of [0, 1, 2])
        expect(new Set(before.map((row) => row[part]?.x)).size).toBe(1)
      await panel.getByRole("img", { name: "Number" }).hover()
      expect(await places(panel)).toEqual(before)
    }

    const rating = panel.getByRole("combobox", { name: "rating" })
    await rating.fill("high")
    await rating.press("Enter")
    await expect(panel.getByRole("img", { name: "Number" })).toHaveCount(0)
    await expect.poll(() => iconsOf(panel)).toEqual(ICONS.with(4, "Text"))
  })

test("a drawing's properties have icons too", async ({ page }) => {
  const drawing = {
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    properties: { tags: ["trip"], rating: 5, due: "2026-12-30" },
    elements: [],
    appState: {},
    files: {},
  }
  await open(page, { "Plan.excalidraw": JSON.stringify(drawing) }, "Plan")
  const frame = page.frameLocator('iframe[title="Drawing (Excalidraw)"]')
  await expect(frame.locator("canvas.interactive")).toBeVisible()
  await frame.getByTestId("main-menu-trigger").click()
  await frame.getByRole("button", { name: "Properties" }).click()
  const panel = page.getByRole("dialog", { name: "Drawing properties" })
  await expect(panel.getByRole("combobox", { name: "due" })).toBeVisible()
  expect(await iconsOf(panel)).toEqual(["Tags", "Number", "Date"])
})
