import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  reloadVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

type Box = { x: number; y: number; width: number; height: number }

/** Waits until the page has drawn what changed so far. */
const nextDrawing = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )

/**
 * Where an element is on screen. Panels are put in their places as a frame is
 * drawn (`ZoneView`), so one asked for before that is where it was.
 */
async function box(target: Locator): Promise<Box> {
  await nextDrawing(target.page())
  const found = await target.boundingBox()
  if (!found) throw new Error("The element has no box")
  return found
}

const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true })
const divider = (page: Page, name: string) =>
  page.getByRole("separator", { name, exact: true })
const middleOf = ({ x, y, width, height }: Box) => ({
  x: x + width / 2,
  y: y + height / 2,
})

function tools(...ids: string[]) {
  return {
    collapsed: false,
    panels: ids.map((toolId) => ({
      tabs: [{ type: "tool", toolId, permanent: true }],
    })),
  }
}

const note = (path: string) => ({
  tabs: [{ type: "note", path }],
  active: 0,
})

/** Opens a vault with two notes side by side and the given sidebars. */
async function openLayout(
  page: Page,
  sidebars: Record<string, unknown>,
  files: Record<string, string> = {},
  main: unknown[] = [note("Alpha.typ"), note("Beta.typ")],
): Promise<void> {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Alpha.typ": `= Alpha\n\n${"A paragraph of the note.\n\n".repeat(60)}`,
    "Beta.typ": "= Beta\n",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: { panels: main },
      sidebars,
    }),
    ...files,
  })
  await openBrowserVault(page)
  await expect(region(page, "Panel 1")).toBeVisible()
}

/** Resizes the window and waits until the page has drawn at its new size. */
async function resizeWindow(
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height })
  await page.waitForFunction((now) => innerWidth === now, width)
  await nextDrawing(page)
}

async function savedLayout(page: Page) {
  return JSON.parse(
    (await readBrowserVault(page, ".rocky/layout.json")) ?? "{}",
  )
}

/** Drags a divider by (dx, dy), checking that it stays under the pointer. */
async function dragDivider(
  page: Page,
  line: Locator,
  dx: number,
  dy = 0,
): Promise<void> {
  const from = middleOf(await box(line))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let step = 1; step <= 5; step++) {
    const to = { x: from.x + (dx * step) / 5, y: from.y + (dy * step) / 5 }
    await page.mouse.move(to.x, to.y)
    const now = middleOf(await box(line))
    if (dx) expect(Math.abs(now.x - to.x)).toBeLessThanOrEqual(1)
    if (dy) expect(Math.abs(now.y - to.y)).toBeLessThanOrEqual(1)
  }
  await page.mouse.up()
}

test("every sidebar follows its divider 1:1, and its size survives a reopen", async ({
  page,
}) => {
  await openLayout(page, {
    left: tools("files"),
    right: tools("backlinks"),
    top: tools("search"),
    bottom: tools("toc"),
  })
  const sizes: Record<string, number> = {}
  for (const [edge, dx, dy] of [
    ["Left", -60, 0],
    ["Right", 50, 0],
    ["Top", 0, -40],
    ["Bottom", 0, 30],
  ] as const) {
    const panel = region(page, `${edge} sidebar panel`)
    const before = await box(panel)
    await dragDivider(
      page,
      divider(page, `Resize ${edge.toLowerCase()} sidebar`),
      dx,
      dy,
    )
    const after = await box(panel)
    const change = dx
      ? after.width - before.width
      : after.height - before.height
    // Sizes are kept in whole pixels.
    expect(Math.abs(change + Math.abs(dx || dy))).toBeLessThanOrEqual(1)
    sizes[edge] = dx ? after.width : after.height
  }

  await expect
    .poll(async () => (await savedLayout(page)).sidebars.bottom.size)
    .toBeCloseTo(sizes.Bottom, 0)
  await reloadVault(page)
  await expect(region(page, "Panel 2")).toBeVisible()
  for (const [edge, size] of Object.entries(sizes)) {
    const after = await box(region(page, `${edge} sidebar panel`))
    const across =
      edge === "Left" || edge === "Right" ? after.width : after.height
    expect(across).toBeCloseTo(size, 0)
  }
})

test("a divider has a wide hit area, the right cursor and stops at sensible sizes", async ({
  page,
}) => {
  await openLayout(page, { left: tools("files") })
  const line = divider(page, "Resize left sidebar")
  const panel = region(page, "Left sidebar panel")
  const at = await box(line)
  expect(at.width).toBeGreaterThanOrEqual(8)
  await expect(line).toHaveCSS("cursor", "col-resize")

  // Far past both ends: neither side is ever squashed.
  await page.mouse.move(at.x + 1, at.y + 200)
  await page.mouse.down()
  await page.mouse.move(2, at.y + 200, { steps: 4 })
  const least = await box(panel)
  expect(least.width).toBeGreaterThanOrEqual(150)
  await page.mouse.move(1275, at.y + 260, { steps: 4 })
  expect((await box(region(page, "Panel 1"))).width).toBeGreaterThanOrEqual(150)
  expect((await box(region(page, "Panel 2"))).width).toBeGreaterThanOrEqual(150)
  await page.mouse.up()
  expect(await page.evaluate(() => String(getSelection()))).toBe("")
})

test("Escape gives up a resize and a double click resets it", async ({
  page,
}) => {
  await openLayout(page, { left: tools("files") })
  const line = divider(page, "Resize left sidebar")
  const panel = region(page, "Left sidebar panel")
  const original = (await box(panel)).width

  const from = middleOf(await box(line))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 90, from.y, { steps: 3 })
  expect((await box(panel)).width).toBeCloseTo(original + 90, 0)
  await page.keyboard.press("Escape")
  // Firefox's press resolves before the page has heard the key.
  await expect(line).not.toHaveAttribute("data-dragging")
  expect((await box(panel)).width).toBeCloseTo(original, 0)
  await page.mouse.move(from.x + 120, from.y)
  await page.mouse.up()
  expect((await box(panel)).width).toBeCloseTo(original, 0)

  await dragDivider(page, line, 100)
  expect((await box(panel)).width).toBeCloseTo(original + 100, 0)
  await line.dblclick()
  await expect.poll(async () => (await box(panel)).width).toBe(original)
})

test("panels side by side resize, reset, and come back as they were", async ({
  page,
}) => {
  await openLayout(page, { left: tools("files") })
  const line = divider(page, "Resize main zone panels")
  const first = region(page, "Panel 1")
  const second = region(page, "Panel 2")
  const before = await box(first)
  expect(before.width).toBeCloseTo((await box(second)).width, 0)

  await dragDivider(page, line, 120)
  const after = (await box(first)).width
  expect(after).toBeCloseTo(before.width + 120, 0)

  await expect
    .poll(async () => (await savedLayout(page)).main.tiling?.tiles[0].size)
    .toBeGreaterThan(1)
  await reloadVault(page)
  await expect(second).toBeVisible()
  expect((await box(first)).width).toBeCloseTo(after, 0)

  await line.dblclick()
  await expect
    .poll(async () => Math.round((await box(first)).width))
    .toBe(Math.round(before.width))
})

test("dividers work with the keyboard alone", async ({ page }) => {
  await openLayout(page, { left: tools("files"), bottom: tools("toc") })
  const left = divider(page, "Resize left sidebar")
  const panel = region(page, "Left sidebar panel")
  const original = (await box(panel)).width
  await expect(left).toHaveAttribute("aria-valuenow", String(original))

  await left.focus()
  await page.keyboard.press("ArrowRight")
  await expect(left).toHaveAttribute("aria-valuenow", String(original + 16))
  expect((await box(panel)).width).toBe(original + 16)
  await page.keyboard.press("Shift+ArrowLeft")
  await expect(left).toHaveAttribute("aria-valuenow", String(original - 48))
  await page.keyboard.press("Home")
  await expect
    .poll(() => left.getAttribute("aria-valuenow"))
    .toBe(await left.getAttribute("aria-valuemin"))
  await expect(left).toBeFocused()

  // The bottom sidebar grows as its line moves up.
  const bottom = divider(page, "Resize bottom sidebar")
  const height = (await box(region(page, "Bottom sidebar panel"))).height
  await bottom.focus()
  await page.keyboard.press("ArrowUp")
  await expect
    .poll(async () => (await box(region(page, "Bottom sidebar panel"))).height)
    .toBe(height + 16)
})

test("a drag crosses a sandboxed frame without losing the divider", async ({
  page,
}) => {
  await openLayout(
    page,
    { left: tools("files") },
    {
      ".rocky/settings.json": JSON.stringify({
        enabledPlugins: ["excalidraw"],
      }),
      "Sketch.excalidraw": JSON.stringify({
        type: "excalidraw",
        version: 2,
        elements: [],
        appState: {},
        files: {},
      }),
    },
    [note("Alpha.typ")],
  )
  await sidebar(page)
    .getByRole("button", { name: "Sketch", exact: true })
    .click()
  const frame = page.locator("iframe")
  await expect(frame).toBeVisible()
  const line = divider(page, "Resize left sidebar")
  const inside = middleOf(await box(frame))
  const from = middleOf(await box(line))
  await dragDivider(page, line, Math.min(200, inside.x - from.x))
  // The button is up: the divider no longer follows.
  const kept = await box(line)
  await page.mouse.move(inside.x + 60, inside.y, { steps: 3 })
  expect(await box(line)).toEqual(kept)
})

test("a collapsed sidebar expands from the same spot to its previous size", async ({
  page,
}) => {
  await openLayout(page, { left: tools("files"), right: tools("backlinks") })
  await dragDivider(page, divider(page, "Resize right sidebar"), 40)
  const panel = region(page, "Right sidebar panel")
  const size = (await box(panel)).width

  const collapse = page.getByRole("button", { name: "Collapse right sidebar" })
  const at = await box(collapse)
  expect(at.width).toBeGreaterThanOrEqual(24)
  // In the window's corner, wherever the sidebar's own edge is.
  expect(at.x + at.width).toBeGreaterThan(1280 - at.width)
  await expect(collapse).toHaveAttribute(
    "title",
    "Collapse right sidebar (Ctrl+Shift+Alt+R)",
  )
  const spot = middleOf(at)
  await page.mouse.click(spot.x, spot.y)
  await expect(panel).toBeHidden()
  const expand = page.getByRole("button", { name: "Expand right sidebar" })
  expect(await box(expand)).toEqual(at)
  await page.mouse.click(spot.x, spot.y)
  await expect(panel).toBeVisible()
  expect((await box(panel)).width).toBe(size)

  await page.keyboard.press("Control+Shift+Alt+r")
  await expect(panel).toBeHidden()
  await page.keyboard.press("Control+Shift+Alt+r")
  await expect(panel).toBeVisible()
  expect((await box(panel)).width).toBe(size)
})

test("every zone stays usable as the window shrinks, and grows back", async ({
  page,
}) => {
  await openLayout(page, {
    left: tools("files", "search"),
    right: tools("backlinks"),
    bottom: tools("toc"),
  })
  const names = [
    "Left sidebar panel",
    "Left sidebar panel 2",
    "Panel 1",
    "Panel 2",
    "Right sidebar panel",
    "Bottom sidebar panel",
  ]
  const boxes = () => Promise.all(names.map((name) => box(region(page, name))))
  const wide = await boxes()
  for (const [width, height] of [
    [1000, 600],
    [700, 420],
  ]) {
    await resizeWindow(page, width, height)
    for (const [index, shown] of (await boxes()).entries()) {
      const at = `${names[index]} at ${width}x${height}`
      expect(shown.width, at).toBeGreaterThanOrEqual(95)
      expect(shown.height, at).toBeGreaterThanOrEqual(90)
      expect(shown.x, at).toBeGreaterThanOrEqual(0)
      expect(shown.x + shown.width, at).toBeLessThanOrEqual(width)
      expect(shown.y + shown.height, at).toBeLessThanOrEqual(height)
    }
    // A long note scrolls in its panel, not the window.
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBeLessThanOrEqual(height)
  }

  await resizeWindow(page, 1280, 720)
  const again = await boxes()
  expect(again).toEqual(wide)
})

test("a divider follows the pointer in a window too tight for the sizes set", async ({
  page,
}) => {
  await openLayout(
    page,
    {
      left: { ...tools("files"), size: 500 },
      right: { ...tools("backlinks"), size: 500 },
    },
    {},
    [note("Alpha.typ")],
  )
  await resizeWindow(page, 1000, 600)
  const left = region(page, "Left sidebar panel")
  const before = (await box(left)).width
  expect(before).toBeLessThan(400)
  await dragDivider(page, divider(page, "Resize right sidebar"), 80)
  // The other sidebar does not grow into the room this one gave.
  expect(Math.abs((await box(left)).width - before)).toBeLessThanOrEqual(1)
})
