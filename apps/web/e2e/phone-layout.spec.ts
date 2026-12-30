import { type CDPSession, devices, type Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The layout on a phone (ADR-0028): sidebars are drawers and the main zone
// shows one panel at a time. The first compile loads the engine.
test.setTimeout(120_000)

const PHONE = { width: 412, height: 839 }

const tool = (toolId: string) => ({ type: "tool", toolId, permanent: true })
const note = (path: string) => ({ type: "note", path })

/** Two main panels with three notes, and sidebars left, right and bottom. */
async function openVault(page: Page): Promise<void> {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": `= Alpha\n\n${"A paragraph of the note.\n\n".repeat(60)}`,
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
    ".rocky/settings.json": "{}",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: {
        panels: [
          { tabs: [note("Alpha.typ"), note("Gamma.typ")], active: 0 },
          { tabs: [note("Beta.typ")], active: 0 },
        ],
      },
      sidebars: {
        left: {
          collapsed: false,
          panels: [{ tabs: [tool("files"), tool("search")] }],
        },
        right: { collapsed: false, panels: [{ tabs: [tool("backlinks")] }] },
        bottom: { collapsed: false, panels: [{ tabs: [tool("toc")] }] },
      },
    }),
  })
  // The server's journeys open the drawer in the helper.
  if (
    !process.env.ROCKY_SERVER_E2E_VAULT &&
    (page.viewportSize()?.width ?? 0) <= 640
  ) {
    await page.getByRole("button", { name: "Open sidebar" }).click()
  }
  await openBrowserVault(page)
}

const drawer = (page: Page, edge: string) =>
  page.getByRole("dialog", { name: `${edge} sidebar` })
const switcher = (page: Page) =>
  page.getByRole("button", { name: /^Switch tab/ })
const openTabs = (page: Page) => page.getByRole("dialog", { name: "Open tabs" })
const article = (page: Page, name: string) =>
  page.getByRole("article", { name, exact: true })

/** Waits until the note is typeset, so its lines stay where they are. */
const rendered = (page: Page) =>
  expect(
    article(page, "Alpha")
      .getByRole("figure", { name: "Rendered Typst" })
      .nth(5),
  ).toBeVisible({ timeout: 60_000 })

test.describe("in a narrow window", () => {
  test.use({ viewport: PHONE })

  test("a drawer traps the focus and gives it back; Escape, scrim and Back close it", async ({
    page,
  }) => {
    await openVault(page)
    await page.keyboard.press("Escape")
    await expect(drawer(page, "Left")).toBeHidden()

    const opener = page.getByRole("button", { name: "Open right sidebar" })
    await opener.focus()
    await page.keyboard.press("Enter")
    const right = drawer(page, "Right")
    await expect(right).toBeVisible()
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press("Tab")
      expect(
        await right.evaluate((one) => one.contains(document.activeElement)),
      ).toBe(true)
    }
    await page.keyboard.press("Escape")
    await expect(right).toBeHidden()
    await expect(opener).toBeFocused()

    await opener.click()
    await expect(right).toBeVisible()
    await page.mouse.click(10, 500)
    await expect(right).toBeHidden()

    const url = page.url()
    await page.getByRole("button", { name: "Open bottom sidebar" }).click()
    await expect(drawer(page, "Bottom")).toBeVisible()
    await page.goBack()
    await expect(drawer(page, "Bottom")).toBeHidden()
    expect(page.url()).toBe(url)
    // One drawer straight after another still leaves Back one step.
    await opener.click()
    await page.keyboard.press("Escape")
    await switcher(page).click()
    await expect(openTabs(page)).toBeVisible()
    await page.goBack()
    await expect(openTabs(page)).toBeHidden()
    await expect(switcher(page)).toBeVisible()
  })

  test("the switcher reaches, marks and closes every open tab", async ({
    page,
  }) => {
    await openVault(page)
    await page.keyboard.press("Escape")
    await expect(article(page, "Alpha")).toBeVisible()

    await switcher(page).click()
    const tabs = openTabs(page)
    await expect(tabs.getByRole("listitem")).toHaveText([
      "Alpha",
      "Gamma",
      "Beta",
    ])
    await expect(
      tabs.getByRole("button", { name: "Alpha", exact: true }),
    ).toHaveAttribute("aria-current", "true")
    await tabs.getByRole("button", { name: "Beta", exact: true }).click()
    await expect(tabs).toBeHidden()
    await expect(article(page, "Beta")).toBeVisible()
    await expect(article(page, "Alpha")).toBeHidden()

    await switcher(page).click()
    await tabs.getByRole("button", { name: "Close Gamma" }).click()
    await expect(tabs.getByRole("listitem")).toHaveText(["Alpha", "Beta"])
    await expect(
      tabs.getByRole("button", { name: "Beta", exact: true }),
    ).toHaveAttribute("aria-current", "true")
  })

  test("Insert link links from the note on screen", async ({ page }) => {
    await openVault(page)
    await page.keyboard.press("Escape")
    await switcher(page).click()
    await openTabs(page)
      .getByRole("button", { name: "Beta", exact: true })
      .click()
    await expect(article(page, "Beta")).toBeVisible()
    await switcher(page).click()
    await openTabs(page)
      .getByRole("button", { name: "Alpha", exact: true })
      .click()
    await expect(article(page, "Alpha")).toBeVisible()

    await page.getByRole("button", { name: "Insert link" }).click()
    const picker = page.getByRole("dialog", { name: "Link to a file" })
    await picker.getByLabel("Filter files").fill("Gamma")
    await picker.getByRole("button", { name: /Gamma/ }).click()
    await page
      .getByRole("dialog", { name: "Link to a heading in Gamma" })
      .getByRole("button", { name: "Whole note" })
      .click()
    await expect
      .poll(() => readBrowserVault(page, "Alpha.typ"))
      .toContain('#link("Gamma")')
    expect(await readBrowserVault(page, "Beta.typ")).toBe("= Beta\n")
  })

  test("with reduced motion a drawer is in its place at once", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await openVault(page)
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Open right sidebar" }).click()
    const panel = page.getByRole("region", { name: "Right sidebar panel" })
    await expect(panel).toBeVisible()
    const box = await panel.boundingBox()
    expect(Math.round(box!.x + box!.width)).toBe(PHONE.width)
  })
})

test("narrowing the window and widening it again keeps the layout and the work", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openVault(page)
  const panels = page.locator("[data-tiles='main'] > [data-panel-tile]")
  await expect(panels.filter({ visible: true })).toHaveCount(2)
  await expect(article(page, "Alpha")).toBeVisible()
  await expect(article(page, "Beta")).toBeVisible()
  const boxes = async () =>
    Promise.all(
      ["Left sidebar panel", "Panel 1", "Panel 2", "Right sidebar panel"].map(
        (name) => page.getByRole("region", { name, exact: true }).boundingBox(),
      ),
    )
  const wide = await boxes()
  await article(page, "Beta")
    .getByRole("button", { name: "Source", exact: true })
    .click()
  const beta = article(page, "Beta").getByRole("textbox", { name: "Beta" })
  await beta.locator(".cm-line").first().click()
  await page.keyboard.press("End")
  await page.keyboard.type(" kept")

  await page.setViewportSize(PHONE)
  await expect(panels.filter({ visible: true })).toHaveCount(1)
  await expect(article(page, "Beta")).toBeVisible()
  await switcher(page).click()
  await openTabs(page)
    .getByRole("button", { name: "Alpha", exact: true })
    .click()
  await expect(article(page, "Alpha")).toBeVisible()
  await page.getByRole("button", { name: "Open sidebar" }).click()
  await expect(sidebar(page)).toBeVisible()

  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(panels.filter({ visible: true })).toHaveCount(2)
  await expect(drawer(page, "Left")).toHaveCount(0)
  expect(await boxes()).toEqual(wide)
  // The same editor: what was typed is there, and can still be undone.
  await expect(beta).toContainText("Beta kept")
  await beta.locator(".cm-line").first().click()
  await page.keyboard.press("Control+z")
  await expect(beta).not.toContainText("kept")
  await expect
    .poll(async () => {
      const saved = JSON.parse(
        (await readBrowserVault(page, ".rocky/layout.json")) ?? "{}",
      )
      return [
        saved.version,
        saved.main.panels.length,
        saved.sidebars.left.collapsed,
      ]
    })
    .toEqual([1, 2, false])
})

/** The left drawer's right side, wherever the drawer is. */
const leftDrawerEnd = (page: Page) =>
  page
    .locator('[data-drawer="left"]')
    .evaluate((panel) => panel.getBoundingClientRect().right)

test.describe("with a finger", () => {
  const { deviceScaleFactor, isMobile, hasTouch, userAgent } =
    devices["Pixel 7"]
  test.use({
    viewport: PHONE,
    deviceScaleFactor,
    isMobile,
    hasTouch,
    userAgent,
  })
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Firefox has no touch emulation",
  )

  type Point = { x: number; y: number }

  /** A finger that the browser itself turns into scrolls, taps and touches. */
  async function finger(page: Page) {
    const cdp: CDPSession = await page.context().newCDPSession(page)
    let at: Point = { x: 0, y: 0 }
    const send = (type: "touchStart" | "touchMove" | "touchEnd") =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [at],
      })
    return {
      down: async (point: Point) => {
        at = point
        await send("touchStart")
      },
      move: async (to: Point, steps = 6) => {
        const from = at
        for (let step = 1; step <= steps; step += 1) {
          at = {
            x: from.x + ((to.x - from.x) * step) / steps,
            y: from.y + ((to.y - from.y) * step) / steps,
          }
          await send("touchMove")
        }
      },
      up: () => send("touchEnd"),
    }
  }

  test("a swipe from the edge pulls a drawer that follows it", async ({
    page,
  }) => {
    await openVault(page)
    await page.keyboard.press("Escape")
    const touch = await finger(page)

    await touch.down({ x: 6, y: 420 })
    await touch.move({ x: 100, y: 420 })
    const early = await leftDrawerEnd(page)
    await touch.move({ x: 200, y: 424 })
    expect((await leftDrawerEnd(page)) - early).toBeCloseTo(100, 0)
    await touch.move({ x: 150, y: 424 })
    expect((await leftDrawerEnd(page)) - early).toBeCloseTo(50, 0)
    // It rests, then lets go before half way: back out.
    await page.waitForTimeout(200)
    await touch.up()
    await expect(page.locator('[data-drawer="left"]')).toBeHidden()

    // Past half way it opens; a swipe back closes it.
    await touch.down({ x: 6, y: 420 })
    await touch.move({ x: 330, y: 420 })
    await touch.up()
    await expect(drawer(page, "Left")).toBeVisible()
    await expect.poll(() => leftDrawerEnd(page)).toBeCloseTo(412 * 0.9, 0)
    await touch.down({ x: 300, y: 600 })
    await touch.move({ x: 60, y: 600 })
    await touch.up()
    await expect(page.locator('[data-drawer="left"]')).toBeHidden()

    await touch.down({ x: 406, y: 420 })
    await touch.move({ x: 100, y: 420 })
    await touch.up()
    await expect(drawer(page, "Right")).toBeVisible()
    await page.goBack()
    await expect(page.locator('[data-drawer="right"]')).toBeHidden()

    await touch.down({ x: 200, y: 832 })
    await touch.move({ x: 200, y: 480 })
    await touch.up()
    await expect(drawer(page, "Bottom")).toBeVisible()
  })

  test("scrolling a note from near the edge only scrolls it", async ({
    page,
  }) => {
    await openVault(page)
    await page.keyboard.press("Escape")
    const alpha = article(page, "Alpha")
    await rendered(page)
    // The note scrolls inside its article, its title with it.
    const title = alpha.getByRole("heading", { name: "Alpha" })
    const top = async () => (await title.boundingBox())!.y
    const before = await top()
    const touch = await finger(page)
    await touch.down({ x: 12, y: 700 })
    await touch.move({ x: 18, y: 400 })
    await touch.up()
    await expect.poll(top).toBeLessThan(before - 200)
    await expect(page.locator('[data-drawer="left"]')).toBeHidden()
  })

  test("the tab sheet is swiped away", async ({ page }) => {
    await openVault(page)
    await page.keyboard.press("Escape")
    await switcher(page).tap()
    const row = openTabs(page).getByRole("button", {
      name: "Alpha",
      exact: true,
    })
    await expect(row).toBeVisible()
    await page.waitForTimeout(300)
    const box = (await row.boundingBox())!
    const touch = await finger(page)
    await touch.down({ x: box.x + 40, y: box.y + 10 })
    await touch.move({ x: box.x + 40, y: 830 })
    await touch.up()
    await expect(openTabs(page)).toBeHidden()
    await expect(article(page, "Alpha")).toBeVisible()
  })

  test("the app's own controls are big enough, and fields do not zoom", async ({
    page,
  }) => {
    await openVault(page)
    await page.waitForTimeout(300)
    const small = (scope: string) =>
      page.locator(`${scope} button:visible`).evaluateAll((buttons) =>
        buttons
          .filter((one) => one.closest("li, [role=tablist]") === null)
          .map((one) => {
            const { width, height } = one.getBoundingClientRect()
            return { name: one.ariaLabel ?? one.textContent, width, height }
          })
          .filter(({ width, height }) => width < 44 || height < 44),
      )
    expect(await small('[data-drawer="left"]')).toEqual([])
    await page.getByRole("tab", { name: "Search" }).tap()
    const field = page.locator('[data-drawer="left"] input:visible').first()
    await field.tap()
    expect(
      await field.evaluate((one) => parseFloat(getComputedStyle(one).fontSize)),
    ).toBeGreaterThanOrEqual(16)
    await page.keyboard.press("Escape")
    await expect(drawer(page, "Left")).toBeHidden()
    expect(await small("[data-shell] > header")).toEqual([])
    await switcher(page).tap()
    await page.waitForTimeout(300)
    const rows = await openTabs(page)
      .getByRole("listitem")
      .getByRole("button")
      .evaluateAll((all) =>
        all.map((one) => one.getBoundingClientRect().height),
      )
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(44)
  })

  test("a keyboard that covers the page leaves the line being typed in view", async ({
    page,
  }) => {
    await openVault(page)
    await page.keyboard.press("Escape")
    const alpha = article(page, "Alpha")
    await rendered(page)
    await alpha.getByRole("button", { name: "Source", exact: true }).tap()
    await expect(
      alpha.getByRole("figure", { name: "Rendered Typst" }),
    ).toHaveCount(0)
    await page.touchscreen.tap(200, 760)
    await page.keyboard.type("typed")
    const line = alpha.locator(".cm-line", { hasText: "typed" })
    await expect(line).toBeVisible()
    // As on iOS: only the visual viewport gets shorter.
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, "height", {
        configurable: true,
        value: 420,
      })
      window.visualViewport?.dispatchEvent(new Event("resize"))
    })
    await expect
      .poll(async () => {
        const box = (await line.boundingBox())!
        return box.y > 0 && box.y + box.height <= 420
      })
      .toBe(true)
  })
  test("a file's menu opens it, with no panel to put to the right", async ({
    page,
  }) => {
    await openVault(page)
    // A row has its buttons once the finger was on it.
    await sidebar(page).getByRole("treeitem", { name: "Gamma" }).tap()
    // Out of sight: a tap while it slides would catch it.
    await expect(page.locator('[data-drawer="left"]')).toBeHidden()
    await page.getByRole("button", { name: "Open sidebar" }).tap()
    await sidebar(page)
      .getByRole("button", { name: "More actions for Gamma" })
      .tap()
    await expect(page.getByRole("menuitem", { name: /^Open/ })).toHaveText([
      "Open in new tab",
    ])
    await page.getByRole("menuitem", { name: "Open in new tab" }).tap()
    await expect(drawer(page, "Left")).toBeHidden()
    await expect(article(page, "Gamma")).toBeVisible()
  })
})
