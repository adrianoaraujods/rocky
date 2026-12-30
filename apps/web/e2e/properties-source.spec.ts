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

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "markdown"] })

const FORMATS = [
  { name: "Typst", path: "Home.typ", open: "/*---", close: "---*/" },
  { name: "Markdown", path: "Home.md", open: "---", close: "---" },
]

async function openHome(page: Page, path: string, text: string) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, [path]: text })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  const panel = page.getByRole("region", { name: "Properties" })
  await expect(panel).toBeVisible({ timeout: 60_000 })
  return {
    panel,
    content: page.locator(".cm-content").first(),
    scroller: page.locator("[data-note-scroller]"),
    mode: (name: string) =>
      page
        .getByRole("group", { name: "View" })
        .getByRole("button", { name, exact: true }),
    saved: () => readBrowserVault(page, path),
  }
}

/** How far below the top of `scroller` the line that reads `text` is. */
async function placeOf(scroller: Locator, text: string): Promise<number> {
  const outer = await scroller.boundingBox()
  const line = await scroller.getByText(text, { exact: true }).boundingBox()
  if (!outer || !line) throw new Error(`"${text}" is not shown`)
  return line.y - outer.y
}

for (const { name, path, open, close } of FORMATS) {
  test(`${name}: the properties show once in source, and what is typed in the panel is entered`, async ({
    page,
  }) => {
    const { panel, content, mode, saved } = await openHome(
      page,
      path,
      `${open}\nstatus: draft\n${close}\nbody\n`,
    )
    // Both a new property and another's value are left as they were typed.
    await panel
      .getByRole("combobox", { name: "New property name" })
      .fill("rating")
    await panel.getByRole("combobox", { name: "New property value" }).fill("5")
    await panel.getByRole("combobox", { name: "status" }).fill("done")
    await mode("Source").click()

    await expect(panel).toBeHidden()
    await expect(content).toContainText("status: done")
    await expect(content).toContainText("rating: 5")
    await expect
      .poll(saved)
      .toBe(`${open}\nstatus: done\nrating: 5\n${close}\nbody\n`)

    if (name === "Typst") {
      await mode("Side by side").click()
      await expect(content).toContainText("status: done")
      await expect(panel).toBeHidden()
    }

    await mode("Live preview").click()
    await expect(panel.getByRole("combobox", { name: "status" })).toHaveValue(
      "done",
    )
    await expect(panel.getByRole("combobox", { name: "rating" })).toHaveValue(
      "5",
    )
    await expect(
      panel.getByRole("combobox", { name: "New property name" }),
    ).toHaveValue("")
  })

  test(`${name}: properties that cannot be read are reported in source`, async ({
    page,
  }) => {
    const { panel, content, mode } = await openHome(
      page,
      path,
      `${open}\nstatus: draft\ntitle: 2024\n${close}\nbody\n`,
    )
    await mode("Source").click()
    await expect(panel.getByRole("alert")).toContainText("could not be read")
    await expect(panel.getByRole("combobox")).toHaveCount(0)

    await content.getByText("title: 2024").click()
    await page.keyboard.press("End")
    await page.keyboard.type(" was good")
    await expect(panel).toBeHidden()
  })
}

const PROPERTIES = Array.from({ length: 14 }, (_, i) => `key${i}: value`)
const LINES = Array.from({ length: 120 }, (_, i) => `Line ${i} of the text`)

test("switching modes keeps the reading place under a tall panel", async ({
  page,
}) => {
  const { panel, scroller, mode } = await openHome(
    page,
    "Home.md",
    `---\n${PROPERTIES.join("\n")}\n---\n${LINES.join("\n\n")}\n`,
  )
  const scrollTo = async (text: string, place: number) => {
    // Lines come into the page as they come near the view.
    await expect(async () => {
      await scroller.evaluate(
        (element, by) => element.scrollBy(0, by),
        (await placeOf(scroller, text)) - place,
      )
      expect(Math.abs((await placeOf(scroller, text)) - place)).toBeLessThan(2)
    }).toPass()
  }
  const isKept = async (text: string, place: number) => {
    // Longer than the place is held for, so that it is where it stays.
    await page.waitForTimeout(1700)
    expect(Math.abs((await placeOf(scroller, text)) - place)).toBeLessThan(4)
  }

  // The panel is half out of view, and the text starts below it.
  await scrollTo("Line 0 of the text", 150)
  await mode("Source").click()
  await isKept("Line 0 of the text", 150)
  await mode("Live preview").click()
  await expect(panel).toBeVisible()
  await isKept("Line 0 of the text", 150)

  // The panel is above what is read, and an edit in it is on its way. The
  // line is just cut off, so that it is surely the first that shows.
  await panel.getByRole("combobox", { name: "key13" }).fill("a longer value")
  await scrollTo("Line 9 of the text", -3)
  await mode("Source").click()
  await isKept("Line 9 of the text", -3)
  await mode("Live preview").click()
  await isKept("Line 9 of the text", -3)
})
