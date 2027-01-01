import { devices, type Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The folders in the location at the top of a tab lead to the file tree. The
// first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const DEEP = "Projects/Garden/Plants"

async function start(page: Page) {
  await page.goto("/")
  const others = Array.from({ length: 60 }, (_, index) => [
    `Alone ${String(index).padStart(2, "0")}.typ`,
    "",
  ])
  await seedBrowserVault(page, {
    ...Object.fromEntries(others),
    "Areas/Home.typ": "= Home\n",
    [`${DEEP}/Fern.typ`]: "= Fern\n",
    [`${DEEP}/Moss.typ`]: "= Moss\n",
    ".rocky/settings.json": "{}",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: {
        panels: [
          { tabs: [{ type: "note", path: `${DEEP}/Fern.typ` }], active: 0 },
        ],
      },
      sidebars: {
        left: {
          collapsed: false,
          panels: [
            {
              tabs: ["files", "search"].map((toolId) => ({
                type: "tool",
                toolId,
                permanent: true,
              })),
              active: 0,
            },
          ],
        },
      },
    }),
  })
}

const bar = (page: Page) => page.locator("[data-tab-toolbar]")
const part = (page: Page, name: string) =>
  bar(page).getByRole("button", { name, exact: true })
const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })

test("a folder in a tab's bar is shown in the file tree, and the tab stays as it is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 400 })
  await start(page)
  await openBrowserVault(page)
  const source = page.getByRole("textbox", { name: "Fern source" })
  await source.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.type("Shade.")

  // Another tool is in front of the tree, and the sidebar is collapsed.
  await page.getByRole("tab", { name: "Search", exact: true }).click()
  await page.keyboard.press("Control+b")
  await expect(sidebar(page)).toBeHidden()
  await expect(page.getByRole("region", { name: "Search" })).toBeHidden()
  await part(page, "Garden").click()
  await expect(row(page, "Garden")).toBeFocused()
  await expect(row(page, "Garden")).toBeInViewport({ ratio: 1 })
  await expect(row(page, "Garden")).toHaveAttribute("aria-expanded", "true")
  // The focus shows after a click too.
  await expect(row(page, "Garden")).toHaveCSS("box-shadow", /2px inset/)
  await expect(
    page.getByRole("tab", { name: "Fern", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
  await expect
    .poll(() => readBrowserVault(page, `${DEEP}/Fern.typ`))
    .toContain("Shade.")

  // With the keyboard, and a tree rooted elsewhere.
  await rowAction(page, "Areas", "Root file tree here")
  await expect(row(page, "Home")).toBeVisible()
  await part(page, "Fern.typ").focus()
  await page.keyboard.press("Shift+Tab")
  await expect(part(page, "Plants")).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(row(page, "Plants")).toBeFocused()
  await part(page, "Fern.typ").click()
  await expect(row(page, "Fern")).toBeFocused()
})

test("the folders give way before the file name, but for the focused one", async ({
  page,
}) => {
  await start(page)
  await openBrowserVault(page)
  await expect(part(page, "Fern.typ")).toBeVisible()
  const cut = (name: string) =>
    part(page, name).evaluate((button) => ({
      cut: button.scrollWidth > button.clientWidth,
      width: button.clientWidth,
    }))
  expect((await cut("Projects")).cut).toBe(false)
  // Two zones and the ribbon leave little for the note.
  await bar(page).evaluate((element) => {
    element.style.width = "300px"
  })
  expect((await cut("Projects")).cut).toBe(true)
  expect((await cut("Fern.typ")).cut).toBe(false)

  await part(page, "Fern.typ").focus()
  await page.keyboard.press("Shift+Tab")
  await expect(part(page, "Plants")).toBeFocused()
  expect((await cut("Plants")).width).toBeGreaterThan(15)
  const outer = await bar(page).boundingBox()
  const name = await part(page, "Fern.typ").boundingBox()
  expect(name!.x + name!.width).toBeLessThanOrEqual(outer!.x + outer!.width)
})

test.describe("on a phone", () => {
  const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"]
  test.use(pixel)
  test.skip(({ browserName }) => browserName !== "chromium", "touch emulation")

  test("a folder opens the drawer at its row", async ({ page }) => {
    await start(page)
    if (!process.env.ROCKY_SERVER_E2E_VAULT)
      await page.getByRole("button", { name: "Open sidebar" }).click()
    await openBrowserVault(page)
    const drawer = page.getByRole("dialog", { name: "Left sidebar" })
    await page.keyboard.press("Escape")
    await expect(drawer).toBeHidden()

    await part(page, "Garden").tap()
    await expect(drawer).toBeVisible()
    await expect(row(page, "Garden")).toBeFocused()
    await expect(row(page, "Garden")).toBeInViewport({ ratio: 1 })
    // Nothing was scrolled sideways to reach the row in the closed drawer.
    await expect.poll(async () => (await drawer.boundingBox())?.x).toBe(0)
    await page.keyboard.press("Escape")
    await expect(drawer).toBeHidden()
    await expect(part(page, "Garden")).toBeInViewport()
  })
})
