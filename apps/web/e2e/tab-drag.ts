/** Helpers for journeys that drag tabs with the real mouse. */
import type { Locator, Page } from "@playwright/test"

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
  await page.mouse.move(to.x, to.y, { steps: 12 })
}

/** What the drag says a drop here does. */
export function dropLabel(page: Page): Locator {
  return page.locator("[data-tab-drop-label]")
}

export function dropPreview(page: Page): Locator {
  return page.locator("[data-tab-drop-preview]")
}

/** The preview's box once it has stopped gliding. */
export async function settledPreview(page: Page): Promise<Box> {
  await dropPreview(page).evaluate((preview) =>
    Promise.all(preview.getAnimations().map((animation) => animation.finished)),
  )
  return boxOf(dropPreview(page))
}
