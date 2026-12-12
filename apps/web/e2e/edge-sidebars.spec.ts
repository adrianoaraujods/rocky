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
  await page.getByRole("button", { name: "Open sidebar", exact: true }).click()
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Alpha", exact: true })
    .click()
  const sourceTab = panel(page, 1).getByRole("tab", {
    name: "Alpha",
    exact: true,
  })

  await dragToWindowEdge(page, sourceTab, "right")
  await page
    .getByRole("button", { name: "Open right sidebar", exact: true })
    .click()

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

  await page
    .getByRole("button", { name: "Close right sidebar", exact: true })
    .click({ position: { x: 25, y: 400 } })
  await expect(edge).toBeHidden()
  await expect(
    page.getByRole("button", { name: "Open right sidebar", exact: true }),
  ).toBeVisible()
})
