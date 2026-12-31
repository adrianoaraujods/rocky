import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// A file's menu in the tree opens it in a tab that stays, in the focused panel
// or in a new one. The first compile loads the engine's WASM and fonts.
test.setTimeout(120_000)

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

async function start(page: Page) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: [
        "image",
        "code",
        "markdown",
        "spreadsheet",
        "excalidraw",
      ],
    }),
    "Home.typ": "= Home\n",
    "Plan.md": "The plan\n",
    "Data.csv": "name,qty\nTea,3\n",
    "main.rs": "fn main() {}\n",
    "Dot.png": [...PIXEL],
    "Sketch.excalidraw": JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "test",
      elements: [],
      appState: {},
      files: {},
    }),
    "Work/Work.typ": "= Work\n",
    "Empty/Inside.typ": "= Inside\n",
  })
  await openBrowserVault(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const panels = (page: Page) => page.getByRole("region", { name: /^Panel \d+$/ })
const tab = (page: Page, name: string) =>
  panels(page).getByRole("tab", { name, exact: true })

const expectTabs = (page: Page, ...wanted: string[][]) =>
  expect
    .poll(async () =>
      Promise.all(
        (await panels(page).all()).map((panel) =>
          panel.getByRole("tab").allTextContents(),
        ),
      ),
    )
    .toEqual(wanted)

test("every type of file opens in a tab that stays, with the focus", async ({
  page,
}) => {
  await start(page)
  const opened: string[] = []
  for (const [name, title = name] of [
    ["Home"],
    ["Plan", "Plan.md"],
    ["Data.csv"],
    ["main.rs"],
    ["Dot.png"],
    ["Sketch", "Sketch.excalidraw"],
    ["Work"],
  ]) {
    await rowAction(page, name, "Open in new tab")
    opened.push(title)
    await expectTabs(page, opened)
    await expect(tab(page, title)).toHaveAttribute("aria-selected", "true")
    await expect(tab(page, title)).toBeFocused()
  }
})

for (const [name, title] of [
  ["Home", "Home"],
  ["Plan", "Plan.md"],
  ["Data.csv", "Data.csv"],
  ["main.rs", "main.rs"],
  ["Dot.png", "Dot.png"],
  ["Sketch", "Sketch.excalidraw"],
])
  test(`${title} opens in a new panel, right of the focused one`, async ({
    page,
  }) => {
    await start(page)
    await rowAction(page, "Work", "Open in new tab")
    await expectTabs(page, ["Work"])
    await rowAction(page, "Empty", "Expand all")
    await rowAction(page, "Inside", "Open to the right")
    await expectTabs(page, ["Work"], ["Inside"])
    await expect(tab(page, "Inside")).toBeFocused()
    await tab(page, "Work").click()

    await rowAction(page, name, "Open to the right")
    await expectTabs(page, ["Work"], [title], ["Inside"])
    await expect(tab(page, title)).toBeFocused()
    const boxes = await Promise.all(
      (await panels(page).all()).map((panel) => panel.boundingBox()),
    )
    expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x)
    expect(boxes[2]!.x).toBeGreaterThan(boxes[1]!.x)
    expect(boxes[1]!.y).toBe(boxes[0]!.y)
  })

test("an open file moves to the right with what was just typed, until there is no room", async ({
  page,
}) => {
  await start(page)
  await row(page, "Plan").click()
  await page.locator(".cm-content").click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.type("Typed. ")
  await rowAction(page, "Plan", "Open to the right")
  await expectTabs(page, ["New tab"], ["Plan.md"])
  await expect(tab(page, "Plan.md")).toBeFocused()
  await expect(page.locator(".cm-content")).toContainText("Typed. The plan")
  await expect
    .poll(() => readBrowserVault(page, "Plan.md"))
    .toBe("Typed. The plan\n")

  await rowAction(page, "Home", "Open to the right")
  await rowAction(page, "main.rs", "Open to the right")
  await expectTabs(page, ["New tab"], ["Plan.md"], ["Home"], ["main.rs"])
  await row(page, "Work").click({ button: "right" })
  const beside = page.getByRole("menuitem", { name: "Open to the right" })
  await expect(beside).toBeDisabled()
  await beside.hover()
  await expect(page.getByRole("tooltip")).toHaveText(
    "There is no room for another panel",
  )
})
