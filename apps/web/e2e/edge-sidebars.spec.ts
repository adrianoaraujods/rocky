import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** One panel of the main zone, numbered from the left. */
function panel(page: Page, number: number): Locator {
  return page.getByRole("region", { name: `Panel ${number}`, exact: true })
}

/** Drags a tab to a window-edge drop zone that appears after the drag starts. */
async function dragToWindowEdge(
  page: Page,
  source: Locator,
  edge: "left" | "right" | "top" | "bottom",
): Promise<void> {
  const sourceBox = await source.boundingBox()
  if (!sourceBox) throw new Error("The tab has no box")
  await page.mouse.move(
    sourceBox.x + sourceBox.width / 2,
    sourceBox.y + sourceBox.height / 2,
  )
  await page.mouse.down()
  await page.mouse.move(
    sourceBox.x + sourceBox.width / 2,
    sourceBox.y + sourceBox.height / 2 + 40,
    { steps: 3 },
  )
  const zone = page.locator(`[data-window-edge="${edge}"]`)
  await expect(zone).toBeVisible()
  const zoneBox = await zone.boundingBox()
  if (!zoneBox) throw new Error("The window-edge drop zone has no box")
  await page.mouse.move(
    zoneBox.x + zoneBox.width / 2,
    zoneBox.y + zoneBox.height / 2,
    { steps: 5 },
  )
  await page.mouse.up()
}

test("a note dragged to a window edge stays editable and closing it removes the sidebar", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Alpha.typ": "= Alpha\n" })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Alpha", exact: true })
    .click()
  const sourceTab = panel(page, 1).getByRole("tab", {
    name: "Alpha",
    exact: true,
  })

  await dragToWindowEdge(page, sourceTab, "right")

  const edge = page.getByRole("region", {
    name: "Right sidebar panel",
    exact: true,
  })
  await expect(
    edge.getByRole("tab", { name: "Alpha", exact: true }),
  ).toBeVisible()
  await expect(edge.getByRole("tablist")).toHaveAttribute(
    "aria-orientation",
    "vertical",
  )
  await edge.getByRole("button", { name: "Source", exact: true }).click()
  await edge
    .getByRole("textbox", { name: "Alpha source", exact: true })
    .fill("= Alpha\n\nEdited in the sidebar.\n")
  await expect(edge.getByText("Saved", { exact: true })).toBeVisible()
  expect(await readBrowserVault(page, "Alpha.typ")).toBe(
    "= Alpha\n\nEdited in the sidebar.\n",
  )

  await edge.getByRole("button", { name: "Close Alpha", exact: true }).click()
  await expect(edge).toHaveCount(0)
  await expect(panel(page, 1).getByText("No note is open.")).toBeVisible()
})

test("a sidebar on a phone opens as a drawer from its edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 500, height: 800 })
  await page.goto("/")
  await seedBrowserVault(page, { "Alpha.typ": "= Alpha\n" })
  if (!process.env.ROCKY_SERVER_E2E_VAULT) {
    await page
      .getByRole("button", { name: "Open sidebar", exact: true })
      .click()
  }
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Alpha", exact: true })
    .click()
  const sourceTab = panel(page, 1).getByRole("tab", {
    name: "Alpha",
    exact: true,
  })

  await dragToWindowEdge(page, sourceTab, "right")
  await page.keyboard.press("Control+Shift+Alt+r")

  const edge = page.getByRole("region", {
    name: "Right sidebar panel",
    exact: true,
  })
  await expect(
    edge.getByRole("tab", { name: "Alpha", exact: true }),
  ).toBeVisible()
  const box = await edge.boundingBox()
  if (!box) throw new Error("The drawer panel has no box")
  expect(box.x + box.width).toBe(500)

  await page.keyboard.press("Control+Shift+Alt+r")
  await expect(edge).toBeHidden()
  await page.getByRole("button", { name: "Open right sidebar" }).click()
  await expect(edge).toBeVisible()

  await page
    .getByRole("button", { name: "Close right sidebar", exact: true })
    .click({ position: { x: 25, y: 400 } })
  await expect(edge).toBeHidden()
})

function sidebarWith(toolId: string) {
  return {
    collapsed: false,
    panels: [{ tabs: [{ type: "tool", toolId, permanent: true }] }],
  }
}

test("each edge shortcut toggles its sidebar and leaves an expand handle", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": "{}",
    ".rocky/layout.json": JSON.stringify({
      version: 1,
      main: { panels: [] },
      sidebars: {
        left: sidebarWith("files"),
        right: sidebarWith("search"),
        top: sidebarWith("backlinks"),
        bottom: sidebarWith("toc"),
      },
    }),
  })
  await openBrowserVault(page)

  for (const [suffix, shortcut] of [
    ["", "Control+b"],
    [" right", "Control+Shift+Alt+r"],
    [" top", "Control+Shift+Alt+t"],
    [" bottom", "Control+Shift+Alt+b"],
  ]) {
    const collapse = page.getByRole("button", {
      name: `Collapse${suffix} sidebar`,
      exact: true,
    })
    const expand = page.getByRole("button", {
      name: `Expand${suffix} sidebar`,
      exact: true,
    })
    await expect(collapse).toBeVisible()
    await page.keyboard.press(shortcut)
    await expect(collapse).toBeHidden()
    await expand.click()
    await expect(collapse).toBeVisible()
    await page.keyboard.press(shortcut)
    await expect(expand).toBeVisible()
    await page.keyboard.press(shortcut)
    await expect(collapse).toBeVisible()
  }

  await page.keyboard.press("Control+Shift+Alt+b")
  await expect
    .poll(async () => {
      const saved = await readBrowserVault(page, ".rocky/layout.json")
      return JSON.parse(saved ?? "{}").sidebars?.bottom?.collapsed
    })
    .toBe(true)
  await page.reload()
  await openBrowserVault(page)
  await expect(
    page.getByRole("button", { name: "Expand bottom sidebar" }),
  ).toBeVisible()
})

test("a sidebar shortcut can be reassigned and an absent edge does nothing", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": "{}" })
  await openBrowserVault(page)

  await page.keyboard.press("Control+p")
  const filter = page.getByRole("textbox", { name: "Filter commands" })
  await filter.fill("right sidebar")
  const absent = page.getByRole("button", { name: /Expand right sidebar/ })
  await expect(absent).toBeDisabled()
  await page.keyboard.press("Control+Shift+Alt+r")
  await expect(absent).toBeVisible()
  await page.keyboard.press("Escape")

  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  await page.getByRole("tab", { name: "Shortcuts" }).click()
  const shortcut = page.getByRole("textbox", { name: "Left sidebar" })
  await expect(shortcut).toHaveValue("Ctrl+B")
  await shortcut.press("Control+p")
  await expect(page.getByRole("alert")).toContainText("already assigned")
  await shortcut.press("Control+Shift+g")
  await expect(shortcut).toHaveValue("Ctrl+Shift+G")
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain("Mod+Shift+G")

  await page.reload()
  await openBrowserVault(page)
  await page.keyboard.press("Control+b")
  await expect(sidebar(page)).toBeVisible()
  await page.keyboard.press("Control+Shift+g")
  await expect(sidebar(page)).toBeHidden()
  await page.keyboard.press("Control+p")
  const expand = page.getByRole("button", { name: /Expand left sidebar/ })
  await expect(expand).toContainText("Ctrl+Shift+G")
  await expand.click()
  await expect(sidebar(page)).toBeVisible()

  await sidebar(page)
    .getByRole("button", { name: "Workspace settings" })
    .click()
  await page.getByRole("tab", { name: "Shortcuts" }).click()
  await page
    .getByRole("button", { name: "Reset left sidebar shortcut" })
    .click()
  await expect(shortcut).toHaveValue("Ctrl+B")
  await page.keyboard.press("Escape")
  await page.keyboard.press("Control+b")
  await expect(sidebar(page)).toBeHidden()
})
