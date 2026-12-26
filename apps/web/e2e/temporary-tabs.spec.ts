import type { Locator, Page } from "@playwright/test"

import {
  newFile,
  openBrowserVault,
  readBrowserVault,
  reloadVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { boxOf, holdTab } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const FILES = {
  ".rocky/settings.json": JSON.stringify({
    enabledPlugins: ["image", "code", "markdown", "spreadsheet", "excalidraw"],
  }),
  "Home.typ":
    '= Home\n\n#link("Ideas")[to ideas] and #link("Plan")[to the plan]\n',
  "Ideas.typ": "= Ideas\n\nSome quokkas.\n",
  "Plan.md": "To [[Home]]\n",
  "Data.csv": "name,qty\nTea,3\n",
  "main.rs": "fn main() {}\n",
  "Sketch.excalidraw": JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "test",
    elements: [
      {
        type: "text",
        id: "text",
        x: 10,
        y: 10,
        width: 5,
        height: 5,
        text: "A plan",
        originalText: "A plan",
        fontSize: 20,
        fontFamily: 5,
      },
    ],
    appState: {},
    files: {},
  }),
}

async function start(page: Page): Promise<void> {
  await page.goto("/")
  await seedBrowserVault(page, FILES)
  await openBrowserVault(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true })

const panels = (page: Page) => page.getByRole("region", { name: /^Panel \d+$/ })
const tab = (page: Page, name: string) =>
  panels(page).getByRole("tab", { name, exact: true })

/** Waits for the tabs of each panel, a temporary one as `(name)`. */
async function expectTabs(page: Page, ...wanted: string[][]): Promise<void> {
  await expect
    .poll(async () => {
      const found: string[][] = []
      for (const panel of await panels(page).all())
        found.push(
          await panel.getByRole("tab").evaluateAll((tabs) =>
            tabs.map((one) => {
              const id = one.getAttribute("aria-describedby")
              const said = id && document.getElementById(id)?.textContent
              const name = one.textContent ?? ""
              return said === "Temporary tab" ? `(${name})` : name
            }),
          ),
        )
      return found
    })
    .toEqual(wanted)
}

const italic = (locator: Locator, text: string) =>
  locator
    .getByText(text, { exact: true })
    .evaluate((element) => getComputedStyle(element).fontStyle)

test("files only read take each other's place, whatever they are", async ({
  page,
}) => {
  await start(page)
  for (const name of ["Home", "Plan", "Data.csv", "main.rs", "Ideas"]) {
    await row(page, name).click()
    await expectTabs(page, [name === "Plan" ? "(Plan.md)" : `(${name})`])
  }
  expect(await italic(tab(page, "Ideas"), "Ideas")).toBe("italic")

  await row(page, "Sketch.excalidraw").click()
  await expect(
    page.frameLocator("iframe").locator("canvas.interactive"),
  ).toBeVisible({ timeout: 30_000 })
  // Longer than a page takes to settle, and to save what it changes by itself.
  await page.waitForTimeout(3000)
  await expectTabs(page, ["(Sketch.excalidraw)"])
  await row(page, "Ideas").click()
  await expectTabs(page, ["(Ideas)"])

  // Kept by a double click, it is told apart no more and stays.
  await tab(page, "Ideas").dblclick()
  await expectTabs(page, ["Ideas"])
  expect(await italic(tab(page, "Ideas"), "Ideas")).toBe("normal")
  await row(page, "Home").click()
  await expectTabs(page, ["Ideas", "(Home)"])

  // One that is open is only shown.
  await row(page, "Ideas").click()
  await expect(tab(page, "Ideas")).toHaveAttribute("aria-selected", "true")
  await expectTabs(page, ["Ideas", "(Home)"])
})

test("an edit keeps the tab, in a spreadsheet's frame too", async ({
  page,
}) => {
  await start(page)
  await row(page, "Data.csv").click()
  const canvas = page.frameLocator("iframe").locator("canvas").first()
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  await expectTabs(page, ["(Data.csv)"])
  const { x, y } = await boxOf(canvas)
  await page.mouse.click(x + 120, y + 70)
  await expectTabs(page, ["(Data.csv)"])
  await page.keyboard.type("Milk")
  await page.keyboard.press("Enter")
  await expectTabs(page, ["Data.csv"])

  await row(page, "main.rs").click()
  await expectTabs(page, ["Data.csv", "(main.rs)"])
  expect(await readBrowserVault(page, "Data.csv")).toContain("Milk")
  await page.locator("[data-code-editor] .cm-content").click()
  await page.keyboard.type("x")
  await page.keyboard.press("Control+z")
  await expectTabs(page, ["Data.csv", "main.rs"])

  // A new note is there to be written in.
  await newFile(page, "Typst note")
  const field = sidebar(page).getByRole("textbox")
  await field.fill("Fresh")
  await field.press("Enter")
  await expectTabs(page, ["Data.csv", "main.rs", "Fresh"])
})

test("Ctrl+click and middle-click open a kept tab in the same panel", async ({
  page,
}) => {
  await start(page)
  const asks: Parameters<Locator["click"]>[0][] = [
    { modifiers: ["Control"] },
    { button: "middle" },
  ]
  /** Clicks `target` in each way, with Home alone open, and expects `name` kept. */
  async function expectNewTab(name: string, target: () => Promise<Locator>) {
    for (const ask of asks) {
      // Quick open, once it is there, hides the tabs.
      await expectTabs(page, ["(Home)"])
      const from = await target()
      await from.click(ask)
      await expectTabs(page, ["(Home)", name])
      await expect(tab(page, name)).toHaveAttribute("aria-selected", "true")
      await page
        .getByRole("button", { name: `Close ${name}`, exact: true })
        .click()
      await expectTabs(page, ["(Home)"])
    }
  }
  await row(page, "Home").click()
  await expectNewTab("main.rs", async () => row(page, "main.rs"))
  await expectNewTab("Ideas", async () => {
    const link = page
      .getByRole("article", { name: "Home" })
      .getByRole("link", { name: "Ideas", exact: true })
    await expect(link).toHaveAttribute("data-link-state", "resolved", {
      timeout: 60_000,
    })
    return link
  })
  await expectNewTab("Ideas", async () => {
    await page.keyboard.press("Control+o")
    const dialog = page.getByRole("dialog", { name: "Quick open" })
    await dialog.getByRole("textbox").fill("Ideas")
    return dialog.getByRole("button", { name: /Ideas/ })
  })
  await page.getByRole("tab", { name: "Backlinks" }).click()
  await expectNewTab("Plan.md", async () =>
    page
      .getByRole("region", { name: "Backlinks" })
      .getByRole("button", { name: "Plan" }),
  )
  await page.getByRole("tab", { name: "Search" }).click()
  await page.getByRole("searchbox", { name: "Search notes" }).fill("quokkas")
  await page.getByRole("tab", { name: "Files" }).click()
  for (const ask of asks) {
    await page.getByRole("tab", { name: "Search" }).click()
    await page
      .getByRole("list", { name: "Search results" })
      .getByRole("button", { name: /Ideas/ })
      .click(ask)
    await expectTabs(page, ["(Home)", "Ideas"])
    await page.getByRole("button", { name: "Close Ideas" }).click()
  }
  await page.getByRole("tab", { name: "Files" }).click()

  // A link in a Markdown note.
  await row(page, "Plan").click()
  for (const ask of asks) {
    await expectTabs(page, ["(Plan.md)"])
    await page.getByRole("link", { name: "Home", exact: true }).click(ask)
    await expectTabs(page, ["(Plan.md)", "Home"])
    await page.getByRole("button", { name: "Close Home" }).click()
  }
})

test("tabs come back as they were, and a move to another panel keeps one", async ({
  page,
}) => {
  await start(page)
  await row(page, "Home").click({ modifiers: ["Control"] })
  await row(page, "main.rs").click()
  await expectTabs(page, ["Home", "(main.rs)"])
  await expect
    .poll(() => readBrowserVault(page, ".rocky/layout.json"))
    .toContain("main.rs")
  await reloadVault(page)
  await expectTabs(page, ["Home", "(main.rs)"])

  const { x, y, width, height } = await boxOf(panels(page).first())
  await holdTab(page, tab(page, "main.rs"), {
    x: x + width - 24,
    y: y + height / 2,
  })
  await page.mouse.up()
  await expectTabs(page, ["Home"], ["main.rs"])
})

for (const [title, path, text, edited] of [
  [
    "Home",
    "Home.typ",
    "/*---\nstatus: draft\n---*/\n\n= Home\n",
    "/*---\nstatus: draft2\n---*/\n\n= Home\n",
  ],
  [
    "Plan.md",
    "Plan.md",
    "---\nstatus: draft\n---\nThe plan\n",
    "---\nstatus: draft2\n---\nThe plan\n",
  ],
])
  test(`a property edited in ${path} right before another file opens is saved, and keeps the tab`, async ({
    page,
  }) => {
    await page.goto("/")
    await seedBrowserVault(page, { ...FILES, [path]: text })
    await openBrowserVault(page)
    await row(page, title.replace(".md", "")).click()
    const status = page.getByRole("textbox", { name: "status", exact: true })
    await expect(status).toHaveValue("draft", { timeout: 60_000 })
    await expectTabs(page, [`(${title})`])
    await status.press("End")
    await status.pressSequentially("2")
    // Leaving the field is what writes it.
    await row(page, "main.rs").click()
    await expectTabs(page, [title, "(main.rs)"])
    await expect.poll(() => readBrowserVault(page, path)).toBe(edited)
  })
