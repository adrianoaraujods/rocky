import { devices, type Locator, type Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Editing on a phone (spec #38, user story 22): a finger on a rendered frame.
// Chromium stands in for Android's WebView; Firefox has no mobile emulation.
// A tablet-sized viewport, so the note column is wide (the vault sidebar
// takes a phone-sized one); touch input is what is under test.
const { deviceScaleFactor, isMobile, hasTouch, userAgent } = devices["Pixel 7"]
test.use({
  viewport: { width: 1000, height: 900 },
  deviceScaleFactor,
  isMobile,
  hasTouch,
  userAgent,
})
test.skip(({ browserName }) => browserName !== "chromium", "Chromium only")

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(90_000)

function note(page: Page): Locator {
  return page.getByRole("article", { name: "Welcome to Rocky" })
}

function frames(page: Page): Locator {
  return note(page).getByRole("figure", { name: "Rendered Typst" })
}

function sourceLine(page: Page, text: string): Locator {
  return note(page).locator(".cm-line", { hasText: text })
}

/** The first paragraph's first line ("Rocky keeps your notes ..."). */
async function firstParagraph(page: Page) {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  const frame = frames(page).nth(1)
  await expect(frame).toBeVisible({ timeout: 60_000 })
  const box = await frame.boundingBox()
  if (!box) throw new Error("The frame has no box")
  // A point on the first word: in from the left edge, in the upper part of
  // the line. The source shows in a different font and wraps differently, so
  // the point lands on the same word only near where both start.
  return { x: box.x + 4, y: box.y + box.height / 3 }
}

test("tapping a frame puts the caret where the finger landed", async ({
  page,
}) => {
  const start = await firstParagraph(page)

  await page.touchscreen.tap(start.x, start.y)
  await page.keyboard.type("X")

  await expect(sourceLine(page, "XRocky keeps")).toBeVisible()
})

test("long-pressing a frame selects the word under the finger", async ({
  page,
}) => {
  const word = await firstParagraph(page)

  // A finger held still. Android's WebView sends these events, and no mouse
  // events (headless Chromium does not recognise a long press).
  await page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)
    if (!target) throw new Error("Nothing under the finger")
    const init = { bubbles: true, cancelable: true, clientX: x, clientY: y }
    for (const type of ["pointerdown", "contextmenu", "pointerup"])
      target.dispatchEvent(
        new PointerEvent(type, { ...init, pointerType: "touch" }),
      )
  }, word)
  await expect(page.getByRole("menu", { name: "Writing" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(".cm-content")).toBeFocused()
  await page.keyboard.type("Z")

  await expect(sourceLine(page, "Z keeps your notes")).toBeVisible()
})

test("the block being edited stays in view when the keyboard opens", async ({
  page,
}) => {
  await firstParagraph(page)
  const viewport = page.viewportSize()
  if (!viewport) throw new Error("No viewport")
  // The last frame that fits on screen, near its bottom edge.
  const tops = await frames(page).evaluateAll((all) =>
    all.map((frame) => frame.getBoundingClientRect().bottom),
  )
  const last = tops.findLastIndex((bottom) => bottom < viewport.height)
  const box = await frames(page).nth(last).boundingBox()
  if (!box) throw new Error("The frame has no box")
  await page.touchscreen.tap(box.x + 4, box.y + 6)
  const open = note(page).locator(".typst-active-block").first()
  await expect(open).toBeInViewport()

  // The keyboard covers the lower half of the screen: the page gets shorter.
  await page.setViewportSize({ ...viewport, height: viewport.height / 2 })

  await expect(open).toBeInViewport()
})

test("tapping a tree row never hits a button that does not show", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Ideas.typ": "= Ideas\n",
    "Plan.typ": "= Plan\n",
  })
  await openBrowserVault(page)
  const row = sidebar(page).locator('[data-path="Plan.typ"]')
  const box = await row.boundingBox()
  if (!box) throw new Error("The row has no box")

  // Where Delete will be: the first tap opens the note and shows the buttons.
  await page.touchscreen.tap(box.x + box.width - 14, box.y + box.height / 2)
  await expect(
    page.getByRole("article", { name: "Plan", exact: true }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Plan.typ")).toBe("= Plan\n")

  await page.touchscreen.tap(box.x + box.width - 14, box.y + box.height / 2)
  await expect(row).toHaveCount(0)
})

test("a folder note's name can be tapped in a narrow sidebar, with the row's buttons shown", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: { panels: [{ tabs: [] }] },
      sidebars: {
        left: {
          collapsed: false,
          size: 180,
          panels: [
            { tabs: [{ type: "tool", toolId: "files", permanent: true }] },
          ],
        },
      },
    }),
    "Projects/Projects.typ": "= All projects\n",
    "Projects/Rocky.typ": "= Rocky\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  const row = tree.getByRole("treeitem", { name: "Projects", exact: true })
  const box = await row.boundingBox()
  if (!box) throw new Error("The row has no box")
  expect(box.width).toBeLessThan(200)
  await page.touchscreen.tap(box.x + 32, box.y + box.height / 2)
  await expect(row).toHaveAttribute("aria-expanded", "true")
  const more = tree.getByRole("button", { name: "More actions for Projects" })
  await expect(more).toBeInViewport({ ratio: 0.9 })

  const name = await tree
    .getByRole("button", { name: "Projects", exact: true })
    .boundingBox()
  if (!name) throw new Error("The name has no box")
  expect(name.width).toBeGreaterThanOrEqual(40)
  await page.touchscreen.tap(name.x + name.width - 4, name.y + name.height / 2)
  await expect(
    page.getByRole("article", { name: "Projects", exact: true }),
  ).toBeVisible()
  await expect(row).toHaveAttribute("aria-expanded", "true")
})

test("a tap on the end of a folder note's name opens it, though the row's buttons come under the finger", async ({
  page,
}) => {
  await page.goto("/")
  const long = "Quarterly planning and everything around it"
  await seedBrowserVault(page, {
    [`${long}/${long}.typ`]: "= Planning\n",
    [`${long}/Rocky.typ`]: "= Rocky\n",
    "Another.typ": "= Another\n",
  })
  await openBrowserVault(page)
  const tree = sidebar(page)
  // The buttons show on the current row only.
  await tree.getByRole("treeitem", { name: "Another", exact: true }).tap()
  const name = await tree
    .getByRole("button", { name: long, exact: true })
    .boundingBox()
  if (!name) throw new Error("The name has no box")

  await page.touchscreen.tap(name.x + name.width - 8, name.y + name.height / 2)

  await expect(
    page.getByRole("article", { name: long, exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("treeitem", { name: long, exact: true }),
  ).toHaveAttribute("aria-expanded", "false")
})

test("a row's button opens its menu, which makes things inside it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Work/Plan.typ": "= Plan\n" })
  await openBrowserVault(page)
  const tree = sidebar(page)
  await tree.getByRole("treeitem", { name: "Work", exact: true }).tap()

  await tree.getByRole("button", { name: "More actions for Work" }).tap()
  await page.getByRole("menuitem", { name: "Folder", exact: true }).tap()
  const field = tree.getByRole("textbox", { name: "Folder name" })
  await expect(field).toBeFocused()
  await field.fill("Trips")
  await field.press("Enter")

  const made = tree.getByRole("treeitem", { name: "Trips", exact: true })
  await expect(made).toHaveAttribute("aria-level", "2")
})

test("a row's button expands and collapses everything inside it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Work/Clients/Acme.typ": "= Acme\n" })
  await openBrowserVault(page)
  const tree = sidebar(page)
  const work = tree.getByRole("treeitem", { name: "Work", exact: true })
  const acme = tree.getByRole("treeitem", { name: "Acme", exact: true })
  // The first tap goes to the row, which opens, and shows its buttons.
  await work.tap()
  await expect(work).toHaveAttribute("aria-expanded", "true")

  await work.getByRole("button", { name: "Collapse all in Work" }).tap()
  await expect(work).toHaveAttribute("aria-expanded", "false")
  await work.getByRole("button", { name: "Expand all in Work" }).tap()
  await expect(acme).toBeVisible()
})
