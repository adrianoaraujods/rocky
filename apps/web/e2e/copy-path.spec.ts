import { devices, type Locator, type Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Copy path ▸ in a file's menu, whose items are in a submenu.
test.setTimeout(120_000)

test.beforeEach(async ({ context, browserName }) => {
  // A browser that a test drives has to be told; Firefox does not know these.
  if (browserName === "chromium")
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
})

async function start(page: Page, { drawer = false } = {}) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({ enabledPlugins: ["markdown"] }),
    "Work/Old plans/My plan.md": "The plan\n",
  })
  // The server's journeys open the drawer in the helper.
  if (drawer && !process.env.ROCKY_SERVER_E2E_VAULT)
    await page.getByRole("button", { name: "Open sidebar" }).tap()
  await openBrowserVault(page)
  await expandTree(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const opener = (page: Page) =>
  page.getByRole("menuitem", { name: "Copy path", exact: true })
const submenu = (page: Page) =>
  page.getByRole("menu", { name: "Copy path", exact: true })
const fromVault = (page: Page) =>
  submenu(page).getByRole("menuitem", { name: "From vault folder" })

/** Has the page keep what it copies: only Chromium lets a test read it back. */
async function watchClipboard(page: Page) {
  await page.evaluate(() => {
    const clipboard = navigator.clipboard
    const write = clipboard.writeText.bind(clipboard)
    clipboard.writeText = async (text) => {
      await write(text)
      document.documentElement.dataset.copied = JSON.stringify(text)
    }
  })
}
const expectCopied = (page: Page, text: string) =>
  expect(page.locator("html")).toHaveAttribute(
    "data-copied",
    JSON.stringify(text),
  )

/** Whether all of the menu is in the window, once it is where it stays. */
async function expectInside(menu: Locator) {
  await expect(menu).toBeVisible()
  await expect(menu).toBeInViewport({ ratio: 1 })
}

test("a submenu opens on hover and copies the path", async ({
  page,
  browserName,
}) => {
  await start(page)
  await watchClipboard(page)
  await row(page, "My plan").click({ button: "right" })
  await opener(page).hover()
  await expect(submenu(page).getByRole("menuitem")).toHaveText([
    "From vault folder",
  ])
  await fromVault(page).click()
  await expectCopied(page, "Work/Old plans/My plan.md")
  if (browserName === "chromium")
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "Work/Old plans/My plan.md",
    )
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(row(page, "My plan")).toBeFocused()
})

test("a submenu works with only the keyboard", async ({ page }) => {
  await start(page)
  await watchClipboard(page)
  await row(page, "Old plans").focus()
  await page.keyboard.press("Shift+F10")
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.type("Copy")
  await expect(opener(page)).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(fromVault(page)).toBeFocused()
  await page.keyboard.press("ArrowLeft")
  await expect(submenu(page)).toHaveCount(0)
  await expect(opener(page)).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(fromVault(page)).toBeFocused()
  await page.keyboard.press("Enter")
  await expectCopied(page, "Work/Old plans")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(row(page, "Old plans")).toBeFocused()
})

test("a submenu stays in the window at its right edge", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await start(page)
  await page.evaluate(() => {
    // The row's menu opens where the pointer is said to be.
    document
      .querySelector('[data-path="Work/Old plans/My plan.md"]')
      ?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: innerWidth - 5,
          clientY: 200,
        }),
      )
  })
  await opener(page).hover()
  await expectInside(submenu(page))
  const [first, second] = await Promise.all([
    opener(page).boundingBox(),
    submenu(page).boundingBox(),
  ])
  // To the left of the item, which it does not cover.
  expect(second!.x + second!.width).toBeLessThanOrEqual(first!.x + 1)
})

test.describe("on a phone", () => {
  const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } =
    devices["Pixel 7"]
  test.use({
    viewport,
    deviceScaleFactor,
    hasTouch,
    userAgent,
    isMobile,
  })
  test.skip(({ browserName }) => browserName !== "chromium", "Chromium only")

  test("a submenu opens on a tap and stays in the window", async ({ page }) => {
    await start(page, { drawer: true })
    await watchClipboard(page)
    await row(page, "Old plans").tap()
    await sidebar(page)
      .getByRole("button", { name: "More actions for Old plans" })
      .tap()
    await opener(page).tap()
    await expectInside(submenu(page))
    await fromVault(page).tap()
    await expectCopied(page, "Work/Old plans")
  })
})
