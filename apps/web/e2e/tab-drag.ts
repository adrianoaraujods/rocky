/** Helpers for journeys that drag tabs with the real mouse. */
import type { Locator, Page } from "@playwright/test"

import { expect } from "./fixtures.ts"

export type Box = { x: number; y: number; width: number; height: number }

export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox()
  if (!box) throw new Error("The element has no box")
  return box
}

/** Presses `tab` and carries it to `to`, without letting go. */
export async function holdTab(
  page: Page,
  tab: Locator,
  to: { x: number; y: number },
): Promise<void> {
  const box = await boxOf(tab)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  // A hand starts slowly. In Firefox a first move that is already over a
  // plugin's frame goes to the frame, and the drag never starts.
  await page.mouse.move(box.x + box.width / 2 + 8, box.y + box.height / 2)
  await page.mouse.move(to.x, to.y, { steps: 12 })
}

/** What the drag says a drop here does. */
export function dropLabel(page: Page): Locator {
  return page.locator("[data-tab-drop-label]")
}

export function dropPreview(page: Page): Locator {
  return page.locator("[data-tab-drop-preview]")
}

/**
 * Makes a panel in the main zone, as a user does: drags the tab `name` to the
 * right side of the panel it is in, which must have another tab to stay open:
 * see `openKept`.
 * The tab is the new panel's only one, and has the focus: what opens next opens
 * there.
 */
export async function splitWithTab(page: Page, name: string): Promise<void> {
  const panels = page.getByRole("region", { name: /^Panel \d+$/ })
  const tab = page.getByRole("tab", { name, exact: true })
  const from = panels.filter({ has: tab })
  const before = await panels.count()
  const { x, y, width, height } = await boxOf(from)
  // A crowded strip may have it out of sight.
  await from.getByRole("tab", { name, exact: true }).scrollIntoViewIfNeeded()
  await holdTab(page, from.getByRole("tab", { name, exact: true }), {
    x: x + width - 24,
    y: y + height / 2,
  })
  await expect(dropLabel(page)).toHaveText("Split right")
  await page.mouse.up()
  await expect(panels).toHaveCount(before + 1)
  await expect(from.getByRole("tab")).toHaveCount(1)
  await expect(from.getByRole("tab")).toBeFocused()
}

/** The preview's box once it has stopped gliding. */
export async function settledPreview(page: Page): Promise<Box> {
  await dropPreview(page).evaluate((preview) =>
    Promise.all(preview.getAnimations().map((animation) => animation.finished)),
  )
  return boxOf(dropPreview(page))
}
