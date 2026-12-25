import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { boxOf, holdTab, splitWithTab } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

function panel(page: Page, number: number): Locator {
  return page.getByRole("region", { name: `Panel ${number}`, exact: true })
}

function tab(within: Locator, name: string): Locator {
  return within.getByRole("tab", { name, exact: true })
}

/** The button that scrolls a crowded strip one way. */
function arrow(
  within: Locator,
  way: "left" | "right" | "up" | "down",
): Locator {
  return within.getByRole("button", { name: `Scroll tabs ${way}` })
}

async function openNote(page: Page, name: string): Promise<void> {
  await sidebar(page).getByRole("button", { name, exact: true }).click()
  await expect(tab(panel(page, 1), name)).toHaveAttribute(
    "aria-selected",
    "true",
  )
}

/** Makes the notes `names`, and opens them, or the ones in `opened`. */
async function openNotes(
  page: Page,
  names: string[],
  opened = names,
): Promise<void> {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    ...Object.fromEntries(names.map((name) => [`${name}.typ`, `= ${name}\n`])),
  })
  await openBrowserVault(page)
  for (const name of opened) await openNote(page, name)
}

test("the left sidebar's tabs are in the ribbon, and the panel names the active one", async ({
  page,
}) => {
  await openNotes(page, ["Alpha", "Beta"])
  const left = page.getByRole("region", {
    name: "Left sidebar panel",
    exact: true,
  })
  const tools = page
    .getByRole("region", { name: "Ribbon" })
    .getByRole("tablist", { name: "Tools", exact: true })
  expect((await boxOf(tools)).width).toBeLessThanOrEqual(44)
  await expect(left.locator("[data-panel-title]")).toHaveText("Files")

  // An icon says its name to the pointer and to the keyboard.
  await tab(tools, "Search").hover()
  await expect(page.getByRole("tooltip")).toHaveText("Search")
  await tab(tools, "Search").click()
  await expect(left.locator("[data-panel-title]")).toHaveText("Search")
  await page.keyboard.press("ArrowDown")
  await expect(tab(tools, "Backlinks")).toBeFocused()
  await expect(page.getByRole("tooltip")).toHaveText("Backlinks")

  // Two notes there keep their names in sight.
  for (const name of ["Alpha", "Beta"]) {
    const rail = await boxOf(tools)
    await holdTab(page, tab(panel(page, 1), name), {
      x: rail.x + rail.width / 2,
      y: rail.y + rail.height - 4,
    })
    await page.mouse.up()
    await expect(tab(tools, name)).toBeFocused()
    await expect(tab(tools, name).getByText(name)).toBeInViewport({ ratio: 1 })
    const text = await boxOf(tab(tools, name).getByText(name))
    expect(text.height).toBeGreaterThan(text.width)
  }
  expect((await boxOf(tools)).width).toBeLessThanOrEqual(44)
  await expect(left.locator("[data-panel-title]")).toHaveText("Beta")
})

test("the keyboard moves among tabs, reorders them and closes them", async ({
  page,
}) => {
  await openNotes(page, ["Alpha", "Beta", "Gamma"])
  const strip = panel(page, 1)
  await tab(strip, "Gamma").click()
  await page.keyboard.press("ArrowLeft")
  await expect(tab(strip, "Beta")).toBeFocused()
  await expect(tab(strip, "Gamma")).toHaveAttribute("aria-selected", "true")

  await page.keyboard.press("Control+Shift+ArrowLeft")
  await expect(strip.getByRole("tab")).toHaveText(["Beta", "Alpha", "Gamma"])
  await expect(tab(strip, "Beta")).toBeFocused()
  await expect
    .poll(async () => {
      const saved = await readBrowserVault(page, ".rocky/layout.json")
      return saved
        ? saved.indexOf("Beta.typ") < saved.indexOf("Alpha.typ")
        : false
    })
    .toBe(true)

  await page.keyboard.press("Delete")
  await expect(strip.getByRole("tab")).toHaveText(["Alpha", "Gamma"])
  await expect(tab(strip, "Gamma")).toBeFocused()
  await page.keyboard.press("Delete")
  await page.keyboard.press("Delete")
  await expect(strip.getByText("No note is open.")).toBeVisible()
  await expect(strip).toBeFocused()
})

test("a tab's menu opens from the pointer and from the keyboard", async ({
  page,
}) => {
  await openNotes(page, ["Alpha", "Beta"])
  const strip = panel(page, 1)
  await tab(strip, "Alpha").click({ button: "right" })
  const menu = page.getByRole("menu", { name: "Alpha tab" })
  await expect(menu.getByRole("menuitem", { name: "Move left" })).toBeDisabled()
  await menu.getByRole("menuitem", { name: "Move right" }).click()
  await expect(strip.getByRole("tab")).toHaveText(["Beta", "Alpha"])
  await expect(menu).toHaveCount(0)
  await expect(tab(strip, "Alpha")).toBeFocused()

  await page.keyboard.press("Shift+F10")
  await expect(menu).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(tab(strip, "Alpha")).toBeFocused()

  await page.keyboard.press("Shift+F10")
  await expect(
    page.locator('[role="menu"]:focus, [role="menu"] :focus'),
  ).toHaveCount(1)
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await expect(strip.getByRole("tab")).toHaveText(["Beta"])
  await expect(tab(strip, "Beta")).toBeFocused()
})

test("the close button shows on the active tab and on hover, and moves nothing", async ({
  page,
}) => {
  await openNotes(page, ["Alpha", "Beta"])
  const strip = panel(page, 1)
  await page.mouse.move(640, 500)
  const close = (name: string) =>
    strip.getByRole("button", { name: `Close ${name}`, exact: true })
  await expect(close("Beta")).toHaveCSS("opacity", "1")
  await expect(close("Alpha")).toHaveCSS("opacity", "0")

  const widths = async () => [
    (await boxOf(tab(strip, "Alpha"))).width,
    (await boxOf(tab(strip, "Beta"))).width,
  ]
  const resting = await widths()
  await tab(strip, "Alpha").hover()
  await expect(close("Alpha")).toHaveCSS("opacity", "1")
  expect(await widths()).toEqual(resting)
  await tab(strip, "Alpha").click()
  await expect(tab(strip, "Alpha")).toHaveAttribute("aria-selected", "true")
  expect(await widths()).toEqual(resting)

  await tab(strip, "Beta").click({ button: "middle" })
  await expect(strip.getByRole("tab")).toHaveText(["Alpha"])
  // Permanent tools do not close.
  const tools = page.getByRole("tablist", { name: "Tools", exact: true })
  await tab(tools, "Search").click({ button: "middle" })
  await expect(tab(tools, "Search")).toBeVisible()
  await expect(tools.getByRole("button")).toHaveCount(0)
})

test("many tabs shrink, then scroll, with the active one in view", async ({
  page,
}) => {
  const names = Array.from({ length: 12 }, (_, i) => `A rather long name ${i}`)
  await openNotes(page, names)
  const strip = panel(page, 1)
  const list = strip.getByRole("tablist")
  const inView = async (name: string) => {
    const view = await boxOf(list)
    const box = await boxOf(tab(strip, name))
    return box.x >= view.x - 1 && box.x + box.width <= view.x + view.width + 1
  }
  expect((await boxOf(tab(strip, names[11]))).width).toBeLessThan(140)
  expect((await boxOf(tab(strip, names[11]))).width).toBeGreaterThan(100)
  expect(await inView(names[11])).toBe(true)
  expect(await inView(names[0])).toBe(false)
  await expect(arrow(strip, "left")).toBeEnabled()
  await expect(arrow(strip, "right")).toBeDisabled()

  // The wheel scrolls the row; the keyboard brings its tab into view.
  await list.hover()
  await page.mouse.wheel(0, -4000)
  await expect.poll(() => inView(names[0])).toBe(true)
  await expect(arrow(strip, "left")).toBeDisabled()
  await expect(arrow(strip, "right")).toBeEnabled()
  await openNote(page, names[11])
  await expect.poll(() => inView(names[11])).toBe(true)
  await tab(strip, names[11]).focus()
  await page.keyboard.press("Home")
  await expect.poll(() => inView(names[0])).toBe(true)

  // The cut name is whole in the tooltip.
  await expect(page.getByRole("tooltip")).toContainText(`${names[0]}.typ`)
})

test("arrows at the ends of a crowded strip scroll its tabs", async ({
  page,
}) => {
  const names = Array.from({ length: 16 }, (_, i) => `A rather long name ${i}`)
  await openNotes(page, names, names.slice(0, 2))
  const strip = panel(page, 1)
  const list = strip.getByRole("tablist")
  const [left, right] = [arrow(strip, "left"), arrow(strip, "right")]
  // They come with the overflow.
  await expect(left).toHaveCount(0)
  await expect(right).toHaveCount(0)
  for (const name of names.slice(2)) await openNote(page, name)
  await expect(left).toBeEnabled()
  await expect(right).toBeDisabled()
  const places = async () => [await boxOf(left), await boxOf(right)]
  const resting = await places()

  // Beside the tabs, not over them.
  const view = await boxOf(list)
  expect(resting[0].x + resting[0].width).toBeLessThanOrEqual(view.x + 1)
  expect(resting[1].x).toBeGreaterThanOrEqual(view.x + view.width - 1)

  // A click scrolls by most of what is in view, and leaves the focus alone.
  const at = () => list.evaluate((element) => element.scrollLeft)
  const end = await at()
  const active = tab(strip, names[15])
  await active.focus()
  await left.click()
  await expect
    .poll(async () => (end - (await at())) / view.width)
    .toBeGreaterThan(0.6)
  expect((end - (await at())) / view.width).toBeLessThan(1)
  await expect(active).toBeFocused()
  await expect(active).toHaveAttribute("aria-selected", "true")
  await expect(right).toBeEnabled()

  // Holding goes on, to the end and no further.
  await right.click()
  await expect(right).toBeDisabled()
  await left.hover()
  await page.mouse.down()
  await expect.poll(at).toBe(0)
  await page.mouse.up()
  await expect(left).toBeDisabled()
  await expect(right).toBeEnabled()
  // A pressed button is drawn a little smaller until it has settled.
  await expect.poll(places).toEqual(resting)
  await expect(strip.getByRole("tab")).toHaveText(names)

  // They are not among the tabs the arrow keys reach.
  await tab(strip, names[0]).focus()
  await page.keyboard.press("ArrowLeft")
  await expect(active).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(tab(strip, names[0])).toBeFocused()

  // They go once the tabs fit.
  for (const name of names.slice(2)) {
    await tab(strip, name).click({ button: "middle" })
  }
  await expect(left).toHaveCount(0)
  await expect(right).toHaveCount(0)
})

test("a strip too short for arrows and a whole tab has none", async ({
  page,
}) => {
  await openNotes(page, ["Alpha", "Beta", "Gamma", "Delta"])
  await splitWithTab(page, "Delta")
  await splitWithTab(page, "Gamma")
  await page.setViewportSize({ width: 960, height: 700 })
  const strip = panel(page, 1)
  await expect.poll(async () => (await boxOf(strip)).width).toBeLessThan(188)
  await expect(arrow(strip, "left")).toHaveCount(0)
  await expect(tab(strip, "Beta")).toHaveAttribute("aria-selected", "true")
  await expect(
    strip.getByRole("button", { name: "Close Beta" }),
  ).toBeInViewport({ ratio: 1 })
})

test("the ribbon's crowded strip has arrows up and down", async ({ page }) => {
  const names = ["Alpha", "Beta", "Gamma", "Delta"]
  await page.setViewportSize({ width: 1280, height: 600 })
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: { panels: [] },
      sidebars: {
        left: {
          collapsed: false,
          panels: [
            {
              tabs: [
                { type: "tool", toolId: "files", permanent: true },
                ...names.map((name) => ({ type: "note", path: `${name}.typ` })),
              ],
              active: 0,
            },
          ],
        },
      },
    }),
    ...Object.fromEntries(names.map((name) => [`${name}.typ`, `= ${name}\n`])),
  })
  await openBrowserVault(page)
  const ribbon = page.getByRole("region", { name: "Ribbon" })
  const list = ribbon.getByRole("tablist", { name: "Tools", exact: true })
  const [up, down] = [arrow(ribbon, "up"), arrow(ribbon, "down")]
  await expect(up).toBeDisabled()
  await expect(down).toBeEnabled()
  const view = await boxOf(list)
  expect((await boxOf(up)).y).toBeLessThan(view.y)
  expect((await boxOf(down)).y).toBeGreaterThanOrEqual(view.y + view.height - 1)

  await down.click()
  await expect(up).toBeEnabled()
  await down.hover()
  await page.mouse.down()
  await expect(down).toBeDisabled()
  await page.mouse.up()
  await expect(tab(list, "Delta")).toBeInViewport({ ratio: 1 })

  // With room for all of them there is nothing to scroll.
  await page.setViewportSize({ width: 1280, height: 1400 })
  await expect(up).toHaveCount(0)
  await expect(down).toHaveCount(0)
})

test("only the focused panel's active tab has the strong marker", async ({
  page,
}) => {
  await openNotes(page, ["Alpha", "Beta"])
  await splitWithTab(page, "Beta")
  await sidebar(page)
    .getByRole("button", { name: "Alpha", exact: true })
    .click()
  const marker = panel(page, 1).locator("[data-tab-marker]")
  await expect(marker).toHaveAttribute("data-tab-marker", "focused")
  const strong = await marker.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  )
  await tab(panel(page, 2), "Beta").click()
  await expect(marker).toHaveAttribute("data-tab-marker", "resting")
  await expect(marker).not.toHaveCSS("background-color", strong)
})

test("files with one name show their folder", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: {
        panels: [
          {
            tabs: [
              { type: "note", path: "Work/Ideas.typ" },
              { type: "note", path: "Home/Ideas.typ" },
              { type: "note", path: "Plan.typ" },
              { type: "note", path: "Log.typ" },
            ],
          },
        ],
      },
      sidebars: {},
    }),
    "Work/Ideas.typ": "= Work\n",
    "Home/Ideas.typ": "= Home\n",
    "Plan.typ": "= Plan\n",
    "Log.typ": "= Log\n",
  })
  await openBrowserVault(page)
  await expect(panel(page, 1).getByRole("tab")).toHaveText([
    "Ideas Work",
    "Ideas Home",
    "Plan",
    "Log",
  ])
  // Also when the panel is narrow: what differs is never cut off.
  await splitWithTab(page, "Log")
  await splitWithTab(page, "Plan")
  const folder = panel(page, 1).getByRole("tab").first().getByText("Work")
  expect(
    await folder.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true)
})

test("the empty main zone's shortcuts show the keybinds as they are set", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    "Alpha.typ": "= Alpha\n",
  })
  await openBrowserVault(page)
  await page.getByRole("button", { name: "Close Welcome to Rocky" }).click()
  const empty = panel(page, 1)
  const quickOpen = empty.getByRole("button", { name: "Quick open" })
  await expect(quickOpen).toContainText("Ctrl+O")
  await expect(
    empty.getByRole("button", { name: "Command palette" }),
  ).toContainText("Ctrl+P")
  await quickOpen.click()
  await expect(page.getByRole("dialog", { name: "Quick open" })).toBeVisible()
  await page.keyboard.press("Escape")
  await empty.getByRole("button", { name: "Command palette" }).click()
  await expect(
    page.getByRole("dialog", { name: "Command palette" }),
  ).toBeVisible()
})
