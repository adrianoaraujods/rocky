import type { Page } from "@playwright/test"

import {
  openVaultButton,
  reachVaultPicker,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

const onServer = process.env.ROCKY_SERVER_E2E_VAULT !== undefined

/** Has vaults opened from now on wait until what it gives is called. */
async function holdOpening(page: Page): Promise<() => Promise<void>> {
  if (onServer) {
    const held: { release?: () => void } = {}
    const released = new Promise<void>((done) => (held.release = done))
    await page.route("**/api/vault/openVault", async (route) => {
      await released
      await route.continue()
    })
    return async () => held.release?.()
  }
  await page.evaluate(() => {
    const held: (() => void)[] = []
    Object.assign(window, {
      openHeldVaults: () => held.splice(0).forEach((open) => open()),
    })
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      this: Worker,
      message: { method?: string },
      ...rest: []
    ) {
      const send = () => post.call(this, message, ...rest)
      if (message?.method === "openVault") held.push(send)
      else send()
    }
  })
  return () =>
    page.evaluate(() =>
      (window as unknown as { openHeldVaults: () => void }).openHeldVaults(),
    )
}

/** Where the app's fixed parts are, and every button of the ribbon. */
function places(page: Page) {
  return page
    .locator(
      '[data-ribbon], [data-ribbon] button, [data-zone], [data-phone-bar], nav[aria-label="Vault"]',
    )
    .evaluateAll((all) =>
      all.map((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return `${element.tagName} ${element.getAttribute("aria-label")} ${x} ${y} ${width} ${height}`
      }),
    )
}

const toasts = (page: Page) =>
  page.getByRole("region", { name: "Notifications" })
const openingToast = (page: Page) =>
  toasts(page)
    .getByRole("listitem")
    .filter({ hasText: /^Opening .+…$/ })

async function start(page: Page) {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "= Alpha\n",
    ".rocky/settings.json": "{}",
  })
  await reachVaultPicker(page)
}

test("the app stays in place while a vault opens, out of use, and a toast says so", async ({
  page,
}) => {
  await start(page)
  const open = await holdOpening(page)
  // There before any message, for screen readers to notice one.
  await expect(toasts(page)).toHaveAttribute("aria-live", "polite")
  await page.getByRole("button", { name: openVaultButton }).click()

  const toast = openingToast(page)
  await expect(toast).toBeVisible()
  await expect(page.locator("[data-ribbon]")).toBeVisible()
  await expect(page.locator('section[data-edge="left"]')).toBeVisible()
  await expect(page.getByRole("button", { name: openVaultButton })).toBeHidden()
  const main = page.getByRole("main")
  await expect(main.getByRole("tab")).toHaveCount(0)
  await expect(main.getByRole("button", { name: "New tab" })).toBeHidden()
  await page.keyboard.press("ControlOrMeta+p")
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await expect(toast).toHaveCSS("font-family", /Geist Variable/)

  // In the corner, once it has come to rest.
  const { width, height } = page.viewportSize()!
  await expect
    .poll(async () => {
      const box = (await toast.boundingBox())!
      return [width - box.x - box.width, height - box.y - box.height]
    })
    .toEqual([16, 16])

  const before = await places(page)
  await open()
  await expect(
    sidebar(page).getByRole("button", { name: "Alpha", exact: true }),
  ).toBeVisible()
  await expect(toast).toHaveCount(0)
  expect(await places(page)).toEqual(before)
  await expect(main.getByRole("tab")).toHaveText(["New tab"])
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 412, height: 839 } })

  test("the toast keeps clear of the bar and the safe areas, and holds still under reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await start(page)
    await holdOpening(page)
    await page.addStyleTag({
      content: ":root { --safe-bottom: 40px; --safe-top: 30px }",
    })
    await page.getByRole("button", { name: "Open sidebar" }).click()
    await page.getByRole("button", { name: openVaultButton }).click()

    const toast = openingToast(page)
    await expect(toast).toBeVisible()
    await expect(toast).toHaveCSS("transition-property", "none")
    await expect(toast.locator("svg")).toHaveCSS("animation-name", "none")
    const box = (await toast.boundingBox())!
    const bar = (await page.locator("[data-phone-bar]").boundingBox())!
    expect(box.y).toBeGreaterThan(bar.y + bar.height)
    expect(box.y + box.height).toBe(839 - 40 - 12)
    expect([box.x, box.width]).toEqual([12, 412 - 24])
  })
})
