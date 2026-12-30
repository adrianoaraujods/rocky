import type { Page } from "@playwright/test"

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

async function openHome(page: Page, path: string, text: string) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    [path]: text,
    "data.json": "{}",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  await expect(page.locator(".cm-content").first()).toBeVisible({
    timeout: 60_000,
  })
  return {
    content: page.locator(".cm-content").first(),
    mode: (name: string) =>
      page
        .getByRole("group", { name: "View" })
        .getByRole("button", { name, exact: true }),
    saved: () => expect.poll(() => readBrowserVault(page, path)),
  }
}

const PRESSED = ["aria-pressed", "true"] as const

for (const path of ["Home.typ", "Home.md"]) {
  test(`${path}: Ctrl+E switches the mode, and typing goes on at the cursor`, async ({
    page,
  }) => {
    const { content, mode, saved } = await openHome(
      page,
      path,
      "First line\n\nSecond line\n",
    )
    await mode("Source").click()
    await content.getByText("Second line").click()
    await page.keyboard.press("Home")
    await page.keyboard.type("a")

    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Live preview")).toHaveAttribute(...PRESSED)
    await page.keyboard.type("b")
    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Source")).toHaveAttribute(...PRESSED)
    await page.keyboard.type("c")
    await saved().toBe("First line\n\nabcSecond line\n")

    // The focus is on a button, not in the text.
    await mode("Live preview").click()
    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Source")).toHaveAttribute(...PRESSED)
    await page.keyboard.type("d")
    await saved().toBe("First line\n\nabcdSecond line\n")
  })

  test(`${path}: Ctrl+E enters what is typed in the properties, and goes to the text`, async ({
    page,
  }) => {
    const [open, close] =
      path === "Home.typ" ? ["/*---", "---*/"] : ["---", "---"]
    const { mode, saved } = await openHome(
      page,
      path,
      `${open}\nstatus: draft\n${close}\nbody\n`,
    )
    const status = page
      .getByRole("region", { name: "Properties" })
      .getByRole("combobox", { name: "status" })
    await status.fill("done")
    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Source")).toHaveAttribute(...PRESSED)
    await expect(page.locator(".cm-content").first()).toBeFocused()
    await saved().toBe(`${open}\nstatus: done\n${close}\nbody\n`)
  })
}

for (const path of ["Home.typ", "Home.md"]) {
  test(`${path}: Ctrl+E keeps the reading place, with the cursor out of view`, async ({
    page,
  }) => {
    const lines = Array.from({ length: 120 }, (_, i) => `Line ${i} of the text`)
    const { content, mode, saved } = await openHome(
      page,
      path,
      `${lines.join("\n\n")}\n`,
    )
    await mode("Source").click()
    await content.getByText("Line 1 of the text", { exact: true }).click()
    await page.keyboard.press("Home")
    const scroller = page.locator("[data-note-scroller]")
    const line = content.getByText("Line 60 of the text", { exact: true })
    const place = async () => (await line.boundingBox())?.y ?? NaN
    const top = (await scroller.boundingBox())?.y ?? NaN
    // Lines come into the page as they come near the view. This one is just
    // cut off, so that it is surely the first that shows.
    await expect(async () => {
      await scroller.evaluate((element) => {
        const { scrollHeight } = element
        const shown = [...element.querySelectorAll(".cm-line")].find(
          ({ textContent }) => textContent === "Line 60 of the text",
        )
        if (!shown) element.scrollTop = scrollHeight / 2
        else
          element.scrollTop +=
            shown.getBoundingClientRect().top -
            element.getBoundingClientRect().top +
            3
      })
      expect(Math.abs((await place()) - top + 3)).toBeLessThan(2)
    }).toPass()

    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Live preview")).toHaveAttribute(...PRESSED)
    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Source")).toHaveAttribute(...PRESSED)
    // Longer than the place is held for, so that it is where it stays.
    await page.waitForTimeout(1700)
    expect(Math.abs((await place()) - top + 3)).toBeLessThan(4)

    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Live preview")).toHaveAttribute(...PRESSED)
    await page.waitForTimeout(1700)
    // A rendered line has no text to find in a Typst note.
    if (path === "Home.md")
      expect(Math.abs((await place()) - top + 3)).toBeLessThan(4)
    else
      expect(await scroller.evaluate((e) => e.scrollTop)).toBeGreaterThan(500)

    await page.keyboard.type("x")
    await saved().toContain("\n\nxLine 1 of the text\n")
  })
}

test("Ctrl+E goes to live preview from side by side and read", async ({
  page,
}) => {
  const { mode } = await openHome(page, "Home.typ", "Some text\n")
  for (const name of ["Side by side", "Read"]) {
    await mode(name).click()
    await page.keyboard.press("ControlOrMeta+e")
    await expect(mode("Live preview")).toHaveAttribute(...PRESSED)
    await expect(page.locator(".cm-content").first()).toBeFocused()
  }
})

test("Ctrl+E keeps the cursor of a table's cell", async ({ page }) => {
  const { mode, saved } = await openHome(
    page,
    "Home.md",
    "Before\n\n| a | b |\n| --- | --- |\n| one | two |\n",
  )
  await page.getByRole("cell", { name: "two" }).click()
  await page.keyboard.press("End")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ControlOrMeta+e")
  await expect(mode("Source")).toHaveAttribute(...PRESSED)
  await page.keyboard.type("x")
  await page.keyboard.press("ControlOrMeta+e")
  await expect(mode("Live preview")).toHaveAttribute(...PRESSED)
  await expect(page.getByRole("table").getByRole("textbox")).toBeFocused()
  await page.keyboard.type("y")
  await saved().toBe("Before\n\n| a | b |\n| --- | --- |\n| one | twxyo |\n")
})

test("the palette has the command, for the tabs with these modes", async ({
  page,
}) => {
  const { mode, saved } = await openHome(page, "Home.md", "text\n")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  const command = palette.getByRole("button", {
    name: /Switch between live preview and source/,
  })
  await page.keyboard.press("ControlOrMeta+p")
  await palette.getByLabel("Filter commands").fill("live preview")
  await expect(command).toContainText("Ctrl+E")
  // Behind a dialog, the note stays as it is.
  await page.keyboard.press("ControlOrMeta+e")
  await expect(palette).toBeVisible()
  await expect(
    page.getByRole("button", {
      name: "Live preview",
      exact: true,
      includeHidden: true,
    }),
  ).toHaveAttribute(...PRESSED)
  await page.keyboard.press("Enter")
  await expect(palette).toHaveCount(0)
  await expect(mode("Source")).toHaveAttribute(...PRESSED)
  await page.keyboard.type("x")
  await saved().toBe("xtext\n")

  await sidebar(page)
    .getByRole("button", { name: "data.json", exact: true })
    .click()
  await expect(
    page.getByRole("tab", { name: "data.json", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("ControlOrMeta+p")
  await palette.getByLabel("Filter commands").fill("live preview")
  await expect(command).toBeDisabled()
})
