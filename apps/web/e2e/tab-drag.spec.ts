import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import {
  type Box,
  boxOf,
  dropLabel,
  dropPreview,
  holdTab,
  settledPreview,
} from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** One panel of the main zone, numbered in reading order. */
function panel(page: Page, number: number): Locator {
  return page.getByRole("region", { name: `Panel ${number}`, exact: true })
}

function edgePanel(page: Page, edge: string): Locator {
  return page.getByRole("region", {
    name: `${edge[0].toUpperCase()}${edge.slice(1)} sidebar panel`,
    exact: true,
  })
}

function tab(within: Locator, name: string): Locator {
  return within.getByRole("tab", { name, exact: true })
}

/** Panel 1 holds Alpha and Beta, panel 2 holds Gamma. */
async function twoPanels(page: Page): Promise<void> {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
  })
  await openBrowserVault(page)
  const open = (name: string) =>
    sidebar(page).getByRole("button", { name, exact: true }).click()
  await open("Alpha")
  await open("Beta")
  await page.getByRole("button", { name: "Split panel" }).click()
  await open("Gamma")
  await expect(tab(panel(page, 2), "Gamma")).toBeVisible()
}

/** The preview shows the panel's real box; borders round to a pixel. */
function expectSameBox(shown: Box, real: Box): void {
  for (const side of ["x", "y", "width", "height"] as const) {
    expect(Math.abs(shown[side] - real[side]), side).toBeLessThanOrEqual(1)
  }
}

for (const { side, at, label, number } of [
  { side: "left", at: [0.1, 0.5], label: "Split left", number: 2 },
  { side: "right", at: [0.9, 0.5], label: "Split right", number: 3 },
  { side: "top", at: [0.5, 0.12], label: "Split up", number: 2 },
  { side: "bottom", at: [0.5, 0.92], label: "Split down", number: 3 },
]) {
  test(`a split on the ${side} lands exactly where the preview showed it`, async ({
    page,
  }) => {
    await twoPanels(page)
    const target = await boxOf(panel(page, 2))
    await holdTab(page, tab(panel(page, 1), "Beta"), {
      x: target.x + target.width * at[0],
      y: target.y + target.height * at[1],
    })
    await expect(dropLabel(page)).toHaveText(label)
    const shown = await settledPreview(page)
    await page.mouse.up()

    const fresh = panel(page, number)
    await expect(tab(fresh, "Beta")).toBeFocused()
    await expect(tab(fresh, "Beta")).toHaveAttribute("aria-selected", "true")
    expectSameBox(shown, await boxOf(fresh))
    await expect(dropPreview(page)).toHaveCount(0)
  })
}

test("a join lands in the panel the preview covered", async ({ page }) => {
  await twoPanels(page)
  const target = await boxOf(panel(page, 2))
  await holdTab(page, tab(panel(page, 1), "Beta"), {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  })
  await expect(dropLabel(page)).toHaveText("Move here")
  const shown = await settledPreview(page)
  await page.mouse.up()

  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma", "Beta"])
  expectSameBox(shown, await boxOf(panel(page, 2)))
})

for (const edge of ["right", "top", "bottom"] as const) {
  test(`a new ${edge} sidebar has the size the preview showed`, async ({
    page,
  }) => {
    await twoPanels(page)
    const { width, height } = page.viewportSize()!
    await holdTab(
      page,
      tab(panel(page, 1), "Beta"),
      {
        right: { x: width - 5, y: height / 2 },
        top: { x: width / 2, y: 20 },
        bottom: { x: width / 2, y: height - 5 },
      }[edge],
    )
    await expect(dropLabel(page)).toHaveText(`New ${edge} sidebar`)
    const shown = await settledPreview(page)
    await page.mouse.up()

    await expect(tab(edgePanel(page, edge), "Beta")).toBeFocused()
    expectSameBox(shown, await boxOf(edgePanel(page, edge)))
  })
}

/** A saved panel of notes, and a saved sidebar with one tool. */
const notes = (...names: string[]) => ({
  tabs: names.map((name) => ({ type: "note", path: `${name}.typ` })),
  active: 0,
})
const tool = (toolId: string, size: number) => ({
  collapsed: false,
  size,
  panels: [{ tabs: [{ type: "tool", toolId, permanent: true }] }],
})

/** `twoPanels` beside two sidebars, with every size set by hand. */
async function resizedPanels(page: Page): Promise<void> {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: {
        panels: [notes("Alpha", "Beta"), notes("Gamma")],
        tiling: {
          axis: "row",
          tiles: [
            { panel: 0, size: 0.8 },
            { panel: 1, size: 1.2 },
          ],
        },
      },
      sidebars: { left: tool("files", 260), right: tool("backlinks", 300) },
    }),
  })
  await openBrowserVault(page)
  await expect(tab(panel(page, 2), "Gamma")).toBeVisible()
}

for (const [size, width, height] of [
  ["a roomy", 1280, 720],
  ["a tight", 860, 560],
] as const) {
  test(`resized panels and sidebars get what the preview showed in ${size} window`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height })
    await resizedPanels(page)
    // Dividers count too, not only the sizes a file brings.
    const line = await boxOf(
      page.getByRole("separator", { name: "Resize left sidebar" }),
    )
    await page.mouse.move(line.x + line.width / 2, height / 2)
    await page.mouse.down()
    await page.mouse.move(line.x + line.width / 2 - 30, height / 2, {
      steps: 4,
    })
    await page.mouse.up()

    // The narrow panel's strip may have scrolled the tab out of view.
    await tab(panel(page, 1), "Beta").click()
    const gamma = await boxOf(panel(page, 2))
    const down = {
      x: gamma.x + gamma.width / 2,
      y: gamma.y + gamma.height * 0.9,
    }
    await holdTab(page, tab(panel(page, 1), "Beta"), down)
    await expect(dropLabel(page)).toHaveText("Split down")
    const half = await settledPreview(page)
    expect(half.width).toBeCloseTo(gamma.width, 0)
    expect(Math.abs(half.height - gamma.height / 2)).toBeLessThanOrEqual(1)
    await page.mouse.up()
    await expect(tab(panel(page, 3), "Beta")).toBeFocused()
    expectSameBox(half, await boxOf(panel(page, 3)))

    // A third sidebar takes its height from the resized middle.
    await holdTab(page, tab(panel(page, 3), "Beta"), {
      x: width / 2,
      y: height - 5,
    })
    await expect(dropLabel(page)).toHaveText("New bottom sidebar")
    const bottom = await settledPreview(page)
    await page.mouse.up()
    await expect(tab(edgePanel(page, "bottom"), "Beta")).toBeFocused()
    expectSameBox(bottom, await boxOf(edgePanel(page, "bottom")))

    // Gamma's own panel goes, and the sidebar keeps the size it was given.
    await holdTab(page, tab(panel(page, 2), "Gamma"), {
      x: width - 5,
      y: height / 3,
    })
    await expect(dropLabel(page)).toHaveText("Move to right sidebar")
    const right = await settledPreview(page)
    await page.mouse.up()
    await expect(tab(edgePanel(page, "right"), "Gamma")).toBeFocused()
    expectSameBox(right, await boxOf(edgePanel(page, "right")))
  })
}

test("the line in a strip marks the place the tab takes", async ({ page }) => {
  await twoPanels(page)
  const beta = await boxOf(panel(page, 1).locator('[data-tab-id="Beta.typ"]'))
  await holdTab(page, tab(panel(page, 2), "Gamma"), {
    x: beta.x + 8,
    y: beta.y + beta.height / 2,
  })
  await expect(dropLabel(page)).toHaveText("Move here")
  const line = await boxOf(page.locator("[data-tab-drop-line]"))
  expect(Math.abs(line.x + line.width / 2 - beta.x)).toBeLessThanOrEqual(1)
  await page.mouse.up()

  await expect(panel(page, 1).getByRole("tab")).toHaveText([
    "Alpha",
    "Gamma",
    "Beta",
  ])
})

test("a side sidebar's strip marks the place between its stacked tabs", async ({
  page,
}) => {
  await twoPanels(page)
  const tools = page.getByRole("tablist", { name: "Tools", exact: true })
  const search = await boxOf(tools.locator('[data-tab-id="tool:search"]'))
  await holdTab(page, tab(panel(page, 1), "Beta"), {
    x: search.x + 40,
    y: search.y + 4,
  })
  const line = await boxOf(page.locator("[data-tab-drop-line]"))
  expect(Math.abs(line.y + line.height / 2 - search.y)).toBeLessThanOrEqual(1)
  await page.mouse.up()

  await expect(tools.getByRole("tab")).toHaveText([
    "Files",
    "Beta",
    "Search",
    "Backlinks",
    "Contents",
  ])
})

test("a drop that does nothing or is not allowed shows no target", async ({
  page,
}) => {
  await twoPanels(page)
  // A panel's only tab, over its own panel.
  const own = await boxOf(panel(page, 2))
  await holdTab(page, tab(panel(page, 2), "Gamma"), {
    x: own.x + own.width * 0.8,
    y: own.y + own.height / 2,
  })
  await expect(page.locator("[data-tab-drag-ghost]")).toHaveText("Gamma")
  await expect(dropPreview(page)).toHaveCount(0)
  await expect(dropLabel(page)).toHaveCount(0)
  await page.mouse.up()
  await expect(page.getByRole("region", { name: /^Panel / })).toHaveCount(2)

  // A tool without extra instances, over the main zone.
  const tools = page.getByRole("tablist", { name: "Tools", exact: true })
  await holdTab(page, tab(tools, "Backlinks"), {
    x: own.x + own.width / 2,
    y: own.y + own.height / 2,
  })
  await expect(dropLabel(page)).toHaveText("Backlinks stays in a sidebar")
  await expect(dropPreview(page)).toHaveCount(0)
  await page.mouse.up()
  await expect(tab(tools, "Backlinks")).toBeVisible()
  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma"])
})

test("Escape cancels a drag, and the release after it does nothing", async ({
  page,
}) => {
  await twoPanels(page)
  const target = await boxOf(panel(page, 2))
  await holdTab(page, tab(panel(page, 1), "Alpha"), {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  })
  await expect(dropPreview(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-tab-drag-overlay]")).toHaveCount(0)
  await page.mouse.up()

  await expect(panel(page, 1).getByRole("tab")).toHaveText(["Alpha", "Beta"])
  // The tab was only held, never clicked.
  await expect(tab(panel(page, 1), "Beta")).toHaveAttribute(
    "aria-selected",
    "true",
  )
  // Clicks work again.
  await tab(panel(page, 1), "Alpha").click()
  await expect(tab(panel(page, 1), "Alpha")).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

test("a drag works over a frame, which would swallow the pointer", async ({
  page,
}) => {
  await twoPanels(page)
  // A frame over the whole target panel, as a drawing's or spreadsheet's is.
  await panel(page, 2).evaluate((element) => {
    const frame = document.createElement("iframe")
    frame.sandbox.add("allow-scripts")
    frame.srcdoc = "<body style='background: #ddd'>frame</body>"
    frame.style.cssText =
      "position: absolute; inset: 29px 0 0; width: 100%; height: 100%"
    element.append(frame)
  })
  const target = await boxOf(panel(page, 2))
  await holdTab(page, tab(panel(page, 1), "Beta"), {
    x: target.x + target.width / 2,
    y: target.y + target.height * 0.9,
  })
  await expect(dropLabel(page)).toHaveText("Split down")
  await page.mouse.up()
  await expect(tab(panel(page, 3), "Beta")).toBeVisible()
})

test("a strip scrolls under a tab held near its end", async ({ page }) => {
  await page.goto("/")
  const names = Array.from({ length: 12 }, (_, i) => `Note number ${i + 1}`)
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    ...Object.fromEntries(names.map((name) => [`${name}.typ`, "= Note\n"])),
  })
  await openBrowserVault(page)
  for (const name of names) {
    await sidebar(page).getByRole("button", { name, exact: true }).click()
    await expect(tab(panel(page, 1), name)).toHaveAttribute(
      "aria-selected",
      "true",
    )
  }
  const strip = panel(page, 1).getByRole("tablist")
  await strip.evaluate((element) => (element.scrollLeft = 0))
  const box = await boxOf(strip)
  await holdTab(page, tab(panel(page, 1), names[0]), {
    x: box.x + box.width - 6,
    y: box.y + box.height / 2,
  })
  await expect
    .poll(() =>
      strip.evaluate(
        ({ scrollLeft, scrollWidth, clientWidth }) =>
          scrollWidth - clientWidth - scrollLeft,
      ),
    )
    .toBeLessThanOrEqual(1)
  await page.mouse.up()
  await expect(panel(page, 1).getByRole("tab").last()).toHaveText(names[0])
})

test("panels split both ways come back after a reload", async ({ page }) => {
  await twoPanels(page)
  const target = await boxOf(panel(page, 2))
  await holdTab(page, tab(panel(page, 1), "Beta"), {
    x: target.x + target.width / 2,
    y: target.y + target.height * 0.92,
  })
  await page.mouse.up()
  const before = await boxOf(panel(page, 3))
  await expect
    .poll(() => readBrowserVault(page, ".rocky/layout.json"))
    .toContain("column")

  await page.reload()
  await openBrowserVault(page)
  await expect(tab(panel(page, 3), "Beta")).toBeVisible()
  expectSameBox(before, await boxOf(panel(page, 3)))
})

test("a tab can be dragged again right after a drop", async ({ page }) => {
  await twoPanels(page)
  const target = await boxOf(panel(page, 2))
  await holdTab(page, tab(panel(page, 1), "Beta"), {
    x: target.x + target.width / 2,
    y: target.y + target.height * 0.92,
  })
  await page.mouse.up()
  await expect(tab(panel(page, 3), "Beta")).toBeVisible()

  const { width, height } = page.viewportSize()!
  await holdTab(page, tab(panel(page, 3), "Beta"), {
    x: width - 4,
    y: height / 2,
  })
  await expect(dropLabel(page)).toHaveText("New right sidebar")
  // The card stays whole at the window's edge.
  const card = await boxOf(page.locator("[data-tab-drag-ghost] > div"))
  expect(card.x + card.width).toBeLessThanOrEqual(width)
  await page.mouse.up()
  await expect(tab(edgePanel(page, "right"), "Beta")).toBeFocused()
  await expect(page.getByRole("region", { name: /^Panel / })).toHaveCount(2)
})
