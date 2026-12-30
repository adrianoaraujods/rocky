import type { Locator, Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { boxOf, dropLabel, holdTab, splitWithTab } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** One panel of the main zone, numbered from the left. */
function panel(page: Page, number: number): Locator {
  return page.getByRole("region", { name: `Panel ${number}`, exact: true })
}

/** A saved panel holding one search: an extra one when it has a query. */
const searchPanel = (query?: string) => ({
  tabs: [
    {
      type: "tool",
      toolId: "search",
      permanent: !query,
      ...(query ? { query } : {}),
    },
  ],
  active: 0,
})

/** Runs one app command through the command palette. */
async function runCommand(page: Page, name: string): Promise<void> {
  await page.keyboard.press("Control+p")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await expect(palette).toBeVisible()
  await palette.getByLabel("Filter commands").fill(name)
  await palette.getByRole("button", { name, exact: true }).click()
  await expect(palette).toHaveCount(0)
}

test("extra tools open in the focused panel with independent queries, roots and close buttons", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": "Welcome home\n",
    "Work/Ideas.typ": "A milestone reached\n",
    "Projects/Rocky.typ": "A different note\n",
  })
  await openBrowserVault(page)
  await runCommand(page, "New file tree")
  await runCommand(page, "New search")
  await splitWithTab(page, "Search")
  const focused = panel(page, 2)

  await runCommand(page, "New search")
  const searchTabs = focused.getByRole("tab", {
    name: "Search",
    exact: true,
  })
  await expect(searchTabs).toHaveCount(2)

  await searchTabs.nth(0).click()
  let search = focused.getByRole("region", { name: "Search", exact: true })
  await search.getByLabel("Search notes").fill("milestone")
  await expect(
    search.getByRole("button", { name: /Ideas.*A milestone reached/ }),
  ).toBeVisible()

  await searchTabs.nth(1).click()
  search = focused.getByRole("region", { name: "Search", exact: true })
  await search.getByLabel("Search notes").fill("absent")
  await expect(search.getByText("No notes match “absent”.")).toBeVisible()

  await searchTabs.nth(0).click()
  search = focused.getByRole("region", { name: "Search", exact: true })
  await expect(search.getByLabel("Search notes")).toHaveValue("milestone")
  await searchTabs.nth(1).click()
  await searchTabs
    .nth(1)
    .locator("..")
    .getByRole("button", { name: "Close Search", exact: true })
    .click()
  await expect(searchTabs).toHaveCount(1)
  const permanentSearch = page
    .getByRole("tablist", { name: "Tools", exact: true })
    .getByRole("tab", { name: "Search", exact: true })
  await expect(permanentSearch).toBeVisible()
  await expect(
    permanentSearch
      .locator("..")
      .getByRole("button", { name: "Close Search", exact: true }),
  ).toHaveCount(0)

  await runCommand(page, "New file tree")
  await runCommand(page, "New file tree")
  const fileTabs = focused.getByRole("tab", { name: "Files", exact: true })
  await expect(fileTabs).toHaveCount(2)

  await fileTabs.nth(0).click()
  let tree = focused.getByRole("navigation", { name: "Vault", exact: true })
  await tree
    .getByRole("button", { name: "Root file tree at Work", exact: true })
    .click()
  await expect(tree.getByText("File tree root: Work")).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toHaveCount(0)

  await fileTabs.nth(1).click()
  tree = focused.getByRole("navigation", { name: "Vault", exact: true })
  await tree
    .getByRole("button", { name: "Root file tree at Projects", exact: true })
    .click()
  await expect(tree.getByText("File tree root: Projects")).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Rocky", exact: true }),
  ).toBeVisible()
  await expect(
    tree.getByRole("button", { name: "Ideas", exact: true }),
  ).toHaveCount(0)

  await fileTabs.nth(0).click()
  tree = focused.getByRole("navigation", { name: "Vault", exact: true })
  await expect(tree.getByText("File tree root: Work")).toBeVisible()
  await fileTabs
    .nth(0)
    .locator("..")
    .getByRole("button", { name: "Close Files", exact: true })
    .click()
  await expect(fileTabs).toHaveCount(1)
  const permanentFiles = page
    .getByRole("tablist", { name: "Tools", exact: true })
    .getByRole("tab", { name: "Files", exact: true })
  await expect(permanentFiles).toBeVisible()
  await expect(
    permanentFiles
      .locator("..")
      .getByRole("button", { name: "Close Files", exact: true }),
  ).toHaveCount(0)
})

test("dragging a permanent file tree into the main zone clones it without moving the original", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Work/Ideas.typ": "= Ideas\n" })
  await openBrowserVault(page)
  const tools = page.getByRole("tablist", { name: "Tools", exact: true })
  const permanent = tools.getByRole("tab", { name: "Files", exact: true })
  const main = panel(page, 1)

  const strip = await boxOf(main.getByRole("tablist"))
  await holdTab(page, permanent, {
    x: strip.x + strip.width - 2,
    y: strip.y + strip.height / 2,
  })
  await expect(dropLabel(page)).toHaveText("Open another Files here")
  await page.mouse.up()

  const extra = main.getByRole("tab", { name: "Files", exact: true })
  await expect(extra).toHaveAttribute("aria-selected", "true")
  await expect(permanent).toBeVisible()
  await expect(
    main.getByRole("navigation", { name: "Vault", exact: true }),
  ).toBeVisible()
  await extra
    .locator("..")
    .getByRole("button", { name: "Close Files", exact: true })
    .click()
  await expect(extra).toHaveCount(0)
  await expect(permanent).toBeVisible()
})

test("a search fills the panel it is in: a sidebar, the main zone or a short bottom sidebar", async ({
  page,
}) => {
  const notes = Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => [
      `Note ${index + 1}.typ`,
      "A milestone\n",
    ]),
  )
  await page.goto("/")
  await seedBrowserVault(page, {
    ...notes,
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: { panels: [searchPanel("milestone"), searchPanel("absent")] },
      sidebars: { bottom: { collapsed: false, panels: [searchPanel()] } },
    }),
  })
  await openBrowserVault(page)

  // Each restored instance answers its own query.
  const first = panel(page, 1).getByRole("region", { name: "Search" })
  const second = panel(page, 2).getByRole("region", { name: "Search" })
  await expect(first.getByText("30 lines in 30 files")).toBeVisible()
  await expect(second.getByText("No notes match “absent”.")).toBeVisible()
  const outer = await panel(page, 1).boundingBox()
  const inner = await first.boundingBox()
  expect(inner?.width).toBeCloseTo(outer?.width ?? 0, 0)

  // The bottom sidebar keeps its height; its list scrolls under the query.
  const edge = page.getByRole("region", { name: "Bottom sidebar panel" })
  const bottom = edge.getByRole("region", { name: "Search" })
  const before = await edge.boundingBox()
  await bottom.getByLabel("Search notes").fill("milestone")
  await expect(bottom.getByText("30 lines in 30 files")).toBeVisible()
  expect((await edge.boundingBox())?.height).toBe(before?.height)
  await bottom.getByLabel("Search notes").press("ArrowDown")
  await page.keyboard.press("End")
  const last = bottom.getByRole("button").last()
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport()
  await expect(bottom.getByLabel("Search notes")).toBeInViewport()
})
