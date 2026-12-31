import { devices, type Locator, type Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { boxOf } from "./tab-drag.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const SETTINGS = JSON.stringify({
  enabledPlugins: ["image", "code", "markdown", "excalidraw"],
})

const DUE = "# When it is over\ndue:   '2026-12-30' # or later\n"
const REST = `title: "Trip"
tags: [work,  'dot net']

# On its own

rating: 4.0
`
const NOTES = [
  ["Typst", "Trip.typ", "/*---\n", "---*/\n= Trip\n"],
  ["Markdown", "Trip.md", "---\n", "---\n# Trip\n"],
] as const

async function open(page: Page, files: Record<string, string>, name: string) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": SETTINGS, ...files })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name, exact: true }).click()
  return page.getByRole("region", { name: "Properties" })
}

const grip = (panel: Locator, key: string) =>
  panel.getByRole("button", { name: `Options for ${key}`, exact: true })

const keysOf = (panel: Locator) =>
  panel
    .locator("[data-property]")
    .evaluateAll((rows) => rows.map((row) => row.dataset.property))

/** The middle of the row of `key`, a little above its half or below. */
async function halfOf(panel: Locator, key: string, half: "upper" | "lower") {
  const { x, y, width, height } = await boxOf(
    panel.locator(`[data-property="${key}"]`),
  )
  return {
    x: x + width / 2,
    y: y + height / 2 + (half === "upper" ? -4 : 4),
  }
}

const yaml = (all: string[]) =>
  `---\n${all.map((key) => `${key}: ${key}\n`).join("")}---\nBody\n`

for (const [type, path, start, end] of NOTES)
  test(`a property of a ${type} note is dragged to its place, and undone`, async ({
    page,
  }) => {
    const before = `${start}${REST}${DUE}${end}`
    const panel = await open(page, { [path]: before }, "Trip")
    const line = panel.locator("[data-property-landing]")
    const from = await boxOf(grip(panel, "due"))
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()

    // It says nothing where the property is now, and where it would land else.
    const own = await halfOf(panel, "due", "lower")
    await page.mouse.move(own.x, own.y, { steps: 4 })
    await expect(line).toHaveCount(0)
    const last = await halfOf(panel, "tags", "lower")
    await page.mouse.move(last.x, last.y, { steps: 4 })
    const to = await halfOf(panel, "tags", "upper")
    await page.mouse.move(to.x, to.y, { steps: 2 })
    await expect(line).toHaveCount(1)
    const tags = await boxOf(panel.locator('[data-property="tags"]'))
    expect(Math.abs((await boxOf(line)).y - tags.y)).toBeLessThanOrEqual(3)

    // Escape gives it up.
    await page.keyboard.press("Escape")
    await expect(line).toHaveCount(0)
    await page.mouse.up()
    expect(await keysOf(panel)).toEqual(["title", "tags", "rating", "due"])

    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await expect(line).toHaveCount(1)
    await page.mouse.up()
    await expect(line).toHaveCount(0)
    expect(await keysOf(panel)).toEqual(["title", "due", "tags", "rating"])
    const moved = REST.replace("tags:", `${DUE}tags:`)
    await expect
      .poll(() => readBrowserVault(page, path))
      .toBe(`${start}${moved}${end}`)

    // One step back in the note's history.
    await page.locator(".cm-content").first().click()
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => readBrowserVault(page, path)).toBe(before)
    await expect
      .poll(() => keysOf(panel))
      .toEqual(["title", "tags", "rating", "due"])
  })

test("a property moves with the keyboard, unless its YAML anchor would break", async ({
  page,
}) => {
  const text = "---\nfirst: &x 1\nsecond: *x\nthird: 3\n---\nBody\n"
  const panel = await open(page, { "Trip.md": text }, "Trip")
  const third = grip(panel, "third")
  await third.press("Alt+ArrowUp")
  await expect(third).toBeFocused()
  expect(await keysOf(panel)).toEqual(["first", "third", "second"])
  const moved = "---\nfirst: &x 1\nthird: 3\nsecond: *x\n---\nBody\n"
  await expect.poll(() => readBrowserVault(page, "Trip.md")).toBe(moved)

  // Refused: it goes back, and the panel says why until another move is made.
  await grip(panel, "first").press("Alt+ArrowDown")
  await expect.poll(() => keysOf(panel)).toEqual(["third", "first", "second"])
  await grip(panel, "first").press("Alt+ArrowDown")
  await expect(panel.getByRole("alert")).toContainText("source view")
  await expect.poll(() => keysOf(panel)).toEqual(["third", "first", "second"])
  await expect(grip(panel, "first")).toBeFocused()
  await third.press("Alt+ArrowDown")
  await expect(panel.getByRole("alert")).toHaveCount(0)
  await expect
    .poll(() => readBrowserVault(page, "Trip.md"))
    .toBe("---\nfirst: &x 1\nthird: 3\nsecond: *x\n---\nBody\n")
})

test("a drawing's property can be dragged too", async ({ page }) => {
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
  await grip(panel, "due").hover()
  await page.mouse.down()
  const to = await halfOf(panel, "tags", "upper")
  await page.mouse.move(to.x, to.y, { steps: 6 })
  await page.mouse.up()
  expect(await keysOf(panel)).toEqual(["due", "tags", "rating"])
  await expect
    .poll(async () =>
      Object.keys(
        JSON.parse((await readBrowserVault(page, "Plan.excalidraw")) || "{}")
          .properties ?? {},
      ),
    )
    .toEqual(["due", "tags", "rating"])
})

test.describe("with a finger", () => {
  const { deviceScaleFactor, isMobile, hasTouch, userAgent, viewport } =
    devices["Pixel 7"]
  test.use({ deviceScaleFactor, isMobile, hasTouch, userAgent, viewport })
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Firefox has no touch emulation",
  )

  test("a swipe over an icon scrolls, and a long press drags", async ({
    page,
  }) => {
    const keys = Array.from({ length: 30 }, (_, at) => `key${at + 10}`)
    await page.goto("/")
    await seedBrowserVault(page, {
      ".rocky/settings.json": SETTINGS,
      "Trip.md": yaml(keys),
    })
    // The server's journeys open the drawer in the helper.
    if (!process.env.ROCKY_SERVER_E2E_VAULT)
      await page.getByRole("button", { name: "Open sidebar" }).tap()
    await openBrowserVault(page)
    await sidebar(page).getByRole("button", { name: "Trip", exact: true }).tap()
    const panel = page.getByRole("region", { name: "Properties" })
    await expect(grip(panel, "key10")).toBeVisible()
    await expect(page.locator('[data-drawer="left"]')).toBeHidden()

    const cdp = await page.context().newCDPSession(page)
    const touch = (type: string, points: { x: number; y: number }[]) =>
      cdp.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints: points,
      })
    const middle = async (key: string) => {
      const { x, y, width, height } = await boxOf(grip(panel, key))
      return { x: x + width / 2, y: y + height / 2 }
    }

    const swipe = await middle("key16")
    const top = (await middle("key10")).y
    await touch("touchStart", [swipe])
    for (let step = 1; step <= 10; step++)
      await touch("touchMove", [{ x: swipe.x, y: swipe.y - step * 12 }])
    await touch("touchEnd", [])
    await expect
      .poll(async () => (await middle("key10")).y)
      .toBeLessThan(top - 40)
    expect(await keysOf(panel)).toEqual(keys)

    // Once the swipe has come to rest.
    await expect
      .poll(async () => {
        const { y } = await middle("key24")
        await page.evaluate(
          () =>
            new Promise((next) =>
              requestAnimationFrame(() => requestAnimationFrame(next)),
            ),
        )
        return (await middle("key24")).y - y
      })
      .toBe(0)
    const from = await middle("key24")
    await touch("touchStart", [from])
    await expect(page.locator("html[data-property-drag]")).toHaveCount(1)
    const to = await halfOf(panel, "key22", "upper")
    for (let step = 1; step <= 6; step++)
      await touch("touchMove", [
        { x: from.x, y: from.y + ((to.y - from.y) * step) / 6 },
      ])
    await expect(panel.locator("[data-property-landing]")).toHaveCount(1)
    expect((await middle("key24")).y).toBeCloseTo(from.y, 0)
    await touch("touchEnd", [])
    const order = [
      ...keys.slice(0, 12),
      "key24",
      "key22",
      "key23",
      ...keys.slice(15),
    ]
    await expect.poll(() => keysOf(panel)).toEqual(order)
    await expect.poll(() => readBrowserVault(page, "Trip.md")).toBe(yaml(order))
  })
})
