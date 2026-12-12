import type { Locator, Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

/** One panel of the main zone, numbered from the left. */
function panel(page: Page, number: number): Locator {
  return page.getByRole("region", { name: `Panel ${number}`, exact: true })
}

/** A tab in a panel's strip, named after its note. */
function tab(page: Page, number: number, name: string): Locator {
  return panel(page, number)
    .getByRole("tablist")
    .getByRole("tab", { name, exact: true })
}

/** Opens the note `name` from the vault's file tree. */
async function openNote(page: Page, name: string): Promise<void> {
  await sidebar(page).getByRole("button", { name, exact: true }).click()
}

test("two notes open as tabs in one panel, and a split panel opens its own note", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
  })
  await openBrowserVault(page)

  // The first note opens as a tab, replacing the sample tab.
  await openNote(page, "Alpha")
  await expect(tab(page, 1, "Alpha")).toBeVisible()
  await expect(page.getByRole("tab", { name: "Welcome to Rocky" })).toHaveCount(
    0,
  )

  // The second note opens beside it in the same panel.
  await openNote(page, "Beta")
  await expect(tab(page, 1, "Beta")).toHaveAttribute("aria-selected", "true")

  // A split adds an empty panel, focused for new notes; an empty panel shows
  // its shortcuts instead of a note.
  await page.getByRole("button", { name: "Split panel" }).click()
  await expect(panel(page, 2).getByText("No note is open.")).toBeVisible()
  await expect(
    panel(page, 2).getByRole("button", { name: "New note" }),
  ).toBeVisible()
  await expect(
    panel(page, 2).getByRole("button", { name: "Switch vault" }),
  ).toBeVisible()
  await expect(
    panel(page, 2).getByRole("button", { name: "Quick open" }),
  ).toBeVisible()
  await expect(tab(page, 1, "Alpha")).toBeVisible()
  await expect(tab(page, 1, "Beta")).toBeVisible()

  // A note opened now lands in the split panel, as its own tab.
  await openNote(page, "Gamma")
  await expect(tab(page, 2, "Gamma")).toHaveAttribute("aria-selected", "true")
})

test("closing tabs removes the panel they emptied; the last panel shows shortcuts", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
  })
  await openBrowserVault(page)

  await openNote(page, "Alpha")
  await openNote(page, "Beta")
  await page.getByRole("button", { name: "Split panel" }).click()
  await openNote(page, "Gamma")
  await expect(tab(page, 2, "Gamma")).toHaveAttribute("aria-selected", "true")

  // Closing the split panel's only tab removes the panel; focus stays where
  // the panel's place was, on the first one.
  await page.getByRole("button", { name: "Close Gamma" }).click()
  await expect(panel(page, 2)).toHaveCount(0)
  await expect(tab(page, 1, "Beta")).toHaveAttribute("aria-selected", "true")

  // Closing the first panel's tabs one by one empties it, but the main zone
  // always keeps one panel, which shows its shortcuts.
  await page.getByRole("button", { name: "Close Beta" }).click()
  await expect(tab(page, 1, "Alpha")).toHaveAttribute("aria-selected", "true")
  await page.getByRole("button", { name: "Close Alpha" }).click()
  await expect(page.getByRole("region", { name: /^Panel / })).toHaveCount(1)
  await expect(panel(page, 1).getByText("No note is open.")).toBeVisible()
})

test("a tab dragged onto another panel's strip moves there, emptying its panel", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
  })
  await openBrowserVault(page)

  // Alpha opens alone in the first panel; the split panel holds Gamma and Beta.
  await openNote(page, "Alpha")
  await page.getByRole("button", { name: "Split panel" }).click()
  await openNote(page, "Gamma")
  await openNote(page, "Beta")
  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma", "Beta"])

  // Alpha drags to the far end of the split panel's strip and joins after
  // Beta, as the drop position says.
  const strip = panel(page, 2).getByRole("tablist")
  const box = await strip.boundingBox()
  if (!box) throw new Error("The strip has no box")
  await tab(page, 1, "Alpha").dragTo(strip, {
    targetPosition: { x: box.width - 2, y: box.height / 2 },
  })

  // The first panel lost its only tab and went away; the main zone keeps one
  // panel, showing the moved tab.
  await expect(page.getByRole("region", { name: /^Panel / })).toHaveCount(1)
  await expect(panel(page, 1).getByRole("tab")).toHaveText([
    "Gamma",
    "Beta",
    "Alpha",
  ])
  await expect(tab(page, 1, "Alpha")).toHaveAttribute("aria-selected", "true")
})

test("dropping a tab on a panel's side makes a fresh panel beside it", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
  })
  await openBrowserVault(page)

  // The first panel holds Alpha and Beta; the split panel holds Gamma.
  await openNote(page, "Alpha")
  await openNote(page, "Beta")
  await page.getByRole("button", { name: "Split panel" }).click()
  await openNote(page, "Gamma")

  // Picking Beta up shows every panel's side drop zones, so the drag moves
  // the mouse by hand: dragTo could not find a zone that appears mid-drag.
  const source = tab(page, 1, "Beta")
  const zone = panel(page, 2).locator('[data-drop-zone="right"]')
  const box = await source.boundingBox()
  if (!box) throw new Error("The tab has no box")
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + 40, { steps: 3 })
  await expect(zone).toBeVisible()

  // Dropping on the split panel's right side makes a third panel with Beta.
  const zoneBox = await zone.boundingBox()
  if (!zoneBox) throw new Error("The drop zone has no box")
  await page.mouse.move(
    zoneBox.x + zoneBox.width / 2,
    zoneBox.y + zoneBox.height / 2,
    { steps: 5 },
  )
  await page.mouse.up()

  await expect(page.getByRole("region", { name: /^Panel / })).toHaveCount(3)
  await expect(panel(page, 1).getByRole("tab")).toHaveText(["Alpha"])
  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma"])
  await expect(panel(page, 3).getByRole("tab")).toHaveText(["Beta"])
  await expect(tab(page, 3, "Beta")).toHaveAttribute("aria-selected", "true")
})

test("the sidebar collapses and expands with its button and Ctrl+B", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Alpha.typ": "= Alpha\n" })
  await openBrowserVault(page)
  await expect(sidebar(page)).toBeVisible()

  // The edge handle collapses the sidebar to its handle...
  await page.getByRole("button", { name: "Collapse sidebar" }).click()
  await expect(sidebar(page)).toBeHidden()
  await expect(
    page.getByRole("button", { name: "Expand sidebar" }),
  ).toBeVisible()

  // ...and the keybind expands it again, both ways.
  await page.keyboard.press("ControlOrMeta+b")
  await expect(sidebar(page)).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Collapse sidebar" }),
  ).toBeVisible()
  await page.keyboard.press("ControlOrMeta+b")
  await expect(sidebar(page)).toBeHidden()
})
