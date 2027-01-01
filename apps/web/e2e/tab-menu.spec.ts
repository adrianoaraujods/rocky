import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  openKept,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const DRAWING = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "rocky",
  elements: [],
  appState: {},
  files: {},
})

const panel = (page: Page, number: number) =>
  page.getByRole("region", { name: `Panel ${number}`, exact: true })
const tab = (within: Page | Locator, name: string) =>
  within.getByRole("tab", { name, exact: true })

async function start(
  page: Page,
  files: Record<string, string>,
  open: string[],
) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["markdown", "excalidraw"],
    }),
    ...files,
  })
  await openBrowserVault(page)
  for (const name of open) {
    await openKept(page, name.replace(/\.(md|excalidraw)$/, ""))
    await expect(tab(page, name)).toHaveAttribute("aria-selected", "true")
  }
}

/** Picks an item in the menu of a tab, with the pointer. */
async function choose(page: Page, on: Locator, item: string) {
  await on.click({ button: "right" })
  await page.getByRole("menuitem", { name: item, exact: true }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
}

test("a note is split in two tabs, and what is typed in both is kept", async ({
  page,
}) => {
  await start(page, { "Alpha.md": "one\n\ntwo\n" }, ["Alpha.md"])
  await choose(page, tab(panel(page, 1), "Alpha.md"), "Split right")
  const left = panel(page, 1).locator(".cm-content")
  const right = panel(page, 2).locator(".cm-content")
  await expect(right).toContainText("two")
  await left.getByText("one").click()
  await page.keyboard.press("End")
  await page.keyboard.type(" left")
  await expect(right).toContainText("one left")
  await right.getByText("two").click()
  await page.keyboard.press("End")
  await page.keyboard.type(" right")
  await expect(left).toContainText("two right")
  await left.getByText("one left").click()
  await page.keyboard.press("End")
  await page.keyboard.type(" again")
  await expect
    .poll(() => readBrowserVault(page, "Alpha.md"))
    .toBe("one left again\n\ntwo right\n")
})

test("a drawing in two tabs is drawn on in both", async ({ page }) => {
  await start(page, { "Map.excalidraw": DRAWING }, ["Map.excalidraw"])
  await choose(page, tab(panel(page, 1), "Map.excalidraw"), "Split down")
  const canvas = (number: number) =>
    panel(page, number)
      .frameLocator('iframe[title="Drawing (Excalidraw)"]')
      .locator("canvas.interactive")
  const count = async () => {
    const text = (await readBrowserVault(page, "Map.excalidraw")) ?? "{}"
    return (JSON.parse(text) as { elements: unknown[] }).elements.length
  }
  /** Draws a rectangle, clear of the panel that the tool opens on the left. */
  async function draw(number: number) {
    await expect(canvas(number)).toBeVisible()
    const box = await canvas(number).boundingBox()
    if (!box) throw new Error("the canvas has no box")
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.click(x, y)
    await page.keyboard.press("r")
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 90, y + 50, { steps: 5 })
    await page.mouse.up()
  }
  await expect(canvas(1)).toBeVisible()
  await expect(canvas(2)).toBeVisible()
  await draw(1)
  await expect.poll(count).toBe(1)
  // The other page opens anew with it, and does not take the focus.
  await expect(panel(page, 2).locator("button[data-waits]")).toHaveCount(0)
  await expect(panel(page, 1).locator("iframe")).toBeFocused()
  await draw(2)
  await expect.poll(count).toBe(2)
  await expect(panel(page, 1).locator("button[data-waits]")).toHaveCount(0)
  await draw(1)
  await expect.poll(count).toBe(3)
})

test("a tab's file is renamed in the tree, or in a dialog without one", async ({
  page,
}) => {
  await start(page, { "Alpha.typ": "= Alpha\n", "Beta.typ": "= Beta\n" }, [
    "Alpha",
    "Beta",
  ])
  const strip = panel(page, 1)
  await choose(page, tab(strip, "Alpha"), "Rename…")
  const field = sidebar(page).getByRole("textbox", {
    name: "New name for Alpha",
  })
  await expect(field).toBeFocused()
  await page.keyboard.type("Gamma")
  await page.keyboard.press("Enter")
  await expect(strip.getByRole("tab")).toHaveText(["Gamma", "Beta"])

  // From the keyboard, with no tree to do it in.
  await tab(strip, "Beta").focus()
  await page.keyboard.press("Control+b")
  await expect(sidebar(page)).toBeHidden()
  await page.keyboard.press("Shift+F10")
  await page.getByRole("menuitem", { name: "Rename…" }).focus()
  await page.keyboard.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Rename Beta" })
  await expect(dialog.getByRole("textbox")).toBeFocused()
  await page.keyboard.type("Delta")
  await page.keyboard.press("Enter")
  await expect(dialog).toHaveCount(0)
  await expect(strip.getByRole("tab")).toHaveText(["Gamma", "Delta"])
  await expect(sidebar(page)).toBeHidden()

  await choose(page, tab(strip, "Gamma"), "Reveal file in Files")
  await expect(
    sidebar(page).getByRole("treeitem", { name: "Gamma" }),
  ).toBeFocused()
  await choose(page, tab(strip, "Gamma"), "Delete file")
  await expect(strip.getByRole("tab")).toHaveText(["Delta"])
  expect(await readBrowserVault(page, "Gamma.typ")).toBeNull()
})

test("Add property goes to the empty property of a tab that did not show", async ({
  page,
}) => {
  const long = Array.from({ length: 80 }, (_, i) => `Line ${i}`).join("\n\n")
  await start(page, { "Alpha.md": `${long}\n`, "Beta.typ": `${long}\n` }, [
    "Alpha.md",
    "Beta",
  ])
  const strip = panel(page, 1)
  const field = strip.getByRole("combobox", { name: "New property name" })
  await choose(page, tab(strip, "Alpha.md"), "Add property")
  await expect(tab(strip, "Alpha.md")).toHaveAttribute("aria-selected", "true")
  await expect(field).toBeFocused()
  await page.keyboard.type("mood")
  await page.keyboard.press("Tab")
  await page.keyboard.type("good")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Alpha.md"))
    .toBe(`---\nmood: good\n---\n${long}\n`)

  // From the end of a note's source.
  await tab(strip, "Beta").click()
  await strip.getByRole("button", { name: "Source", exact: true }).click()
  await strip.locator(".cm-content").click()
  await page.keyboard.press("Control+End")
  await choose(page, tab(strip, "Beta"), "Add property")
  await expect(field).toBeFocused()
  await expect(field).toBeInViewport()
})
