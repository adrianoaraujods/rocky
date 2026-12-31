import type { Page } from "@playwright/test"

import {
  expandTree,
  newFile,
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// New files from templates (issue #148). The first compile loads the engine's
// WASM and fonts, and the drawing page is large.
test.setTimeout(120_000)

const COMMAND = "New from template…"

const DRAWING = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "rocky",
  elements: [
    {
      id: "text",
      type: "text",
      x: 10,
      y: 20,
      width: 12,
      height: 25,
      angle: 0,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      seed: 1,
      version: 1,
      versionNonce: 1,
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
      text: "About {{ title }}",
      originalText: "About {{ title }}",
      fontSize: 20,
      fontFamily: 5,
      textAlign: "left",
      verticalAlign: "top",
      containerId: null,
      autoResize: true,
      lineHeight: 1.25,
    },
  ],
  appState: {},
  files: {},
  properties: { title: "{{ title }}" },
})

async function start(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["markdown", "excalidraw", "spreadsheet", "templates"],
    }),
    "Work/Ideas.md": "Ideas\n",
    ...files,
  })
  await openBrowserVault(page)
  await expandTree(page)
}

const picker = (page: Page) => page.getByRole("dialog", { name: COMMAND })

/** Picks the template `file` and gives the new file the name `name`. */
async function make(page: Page, file: string, name: string) {
  await picker(page).getByRole("button", { name: file }).click()
  await expect(
    sidebar(page).getByRole("textbox", { name: /^Name of the new file from/ }),
  ).toBeFocused()
  await page.keyboard.type(name)
  await page.keyboard.press("Enter")
}

const tab = (page: Page, name: string) =>
  page.getByRole("tab", { name, exact: true, selected: true })

test("a note is made from a template in the folder its menu was opened on", async ({
  page,
}) => {
  await start(page, {
    "Templates/Meeting.md":
      "---\nabout: {{ title }}\non: {{ today }}\n---\n# {{ title }}\n\nMade {{ now }} \\{{ x }}\n",
  })
  await rowAction(page, "Work", COMMAND)
  await make(page, "Meeting.md", "Monday - 1")

  await expect(tab(page, "Monday - 1.md")).toBeVisible()
  const made = (await readBrowserVault(page, "Work/Monday - 1.md")) ?? ""
  const today = await page.evaluate(() => {
    // Sweden writes dates as ISO does.
    return new Date().toLocaleDateString("sv-SE")
  })
  expect(made).toContain(
    `---\nabout: Monday - 1\non: ${today}\n---\n# Monday - 1\n\nMade ${today}T`,
  )
  expect(made).toContain("{{ x }}")
  await expect(page.locator(".cm-content")).toContainText("Monday - 1")
})

test("the command makes a Typst note next to the open file, with what was just typed in the template", async ({
  page,
}) => {
  await start(page, { "Templates/Day.typ": "= {{ title }}\n" })
  await sidebar(page).getByRole("treeitem", { name: "Day" }).click()
  const editor = page.locator(".cm-content")
  await editor.click()
  await page.keyboard.press("Control+End")
  await page.keyboard.type("Typed.")
  await expect(editor).toContainText("Typed.")
  await page.keyboard.press("Control+p")
  await page.keyboard.type("New from template")
  await page.keyboard.press("Enter")
  await make(page, "Day.typ", "Tuesday")

  await expect(tab(page, "Tuesday")).toBeVisible()
  await expect(editor).toContainText("Tuesday")
  expect(await readBrowserVault(page, "Templates/Tuesday.typ")).toBe(
    "= Tuesday\nTyped.",
  )
})

test("a drawing's text gets a box of its size, and a sheet its cells", async ({
  page,
}) => {
  await start(page, {
    "Templates/Board.excalidraw": DRAWING,
    "Templates/Costs.csv": "For,{{ title }}\n1,2\n",
  })
  await newFile(page, COMMAND)
  await make(page, "Board.excalidraw", "A rather long name")
  type Drawing = {
    elements: { text: string; width: number; customData?: unknown }[]
    properties: unknown
  }
  // The page writes the box it measured.
  await expect
    .poll(async () => {
      const text = await readBrowserVault(page, "A rather long name.excalidraw")
      return (JSON.parse(text || "{}") as Partial<Drawing>).elements?.[0]?.width
    })
    .toBeGreaterThan(150)
  const drawing = JSON.parse(
    (await readBrowserVault(page, "A rather long name.excalidraw")) ?? "",
  ) as Drawing
  expect(drawing.elements[0]?.text).toBe("About A rather long name")
  expect(drawing.elements[0]?.customData).toBeUndefined()
  expect(drawing.properties).toEqual({ title: "A rather long name" })

  await newFile(page, COMMAND)
  await make(page, "Costs.csv", "May")
  await expect(tab(page, "May.csv")).toBeVisible()
  expect(await readBrowserVault(page, "May.csv")).toBe("For,May\n1,2\n")
})

test("a template that asks for something unknown makes nothing and says where", async ({
  page,
}) => {
  await start(page, { "Templates/Day.md": "One\n\n{{ author }}\n" })
  await newFile(page, COMMAND)
  await make(page, "Day.md", "Monday")

  await expect(sidebar(page).getByRole("alert")).toContainText(
    'line 3: "{{ author }}" is not known',
  )
  expect(await readBrowserVault(page, "Monday.md")).toBeNull()
})

test("without templates the picker says how to make one, and it is gone with its plugin", async ({
  page,
}) => {
  await start(page, {})
  await page.getByRole("button", { name: "New tab" }).first().click()
  await page.getByRole("button", { name: COMMAND }).click()
  await expect(picker(page)).toContainText(
    "Put a file in a folder called “Templates”",
  )
  await page.keyboard.press("Escape")

  await page.keyboard.press("Control+p")
  await page.keyboard.type("Workspace settings")
  await page.keyboard.press("Enter")
  const settings = page.getByRole("dialog", { name: "Workspace settings" })
  const folder = settings.getByRole("textbox", { name: "Templates folder" })
  await expect(folder).toHaveValue("Templates")
  await folder.fill("Work")
  await folder.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, ".rocky/settings.json"))
    .toContain('"templates.folder": "Work"')
  await settings.getByRole("button", { name: /^Close/ }).click()
  await page.getByRole("button", { name: COMMAND }).click()
  await expect(
    picker(page).getByRole("button", { name: "Ideas.md" }),
  ).toBeVisible()
  await page.keyboard.press("Escape")

  await page.keyboard.press("Control+p")
  await page.keyboard.type("Workspace settings")
  await page.keyboard.press("Enter")
  await settings.getByRole("tab", { name: "Plugins" }).click()
  await settings.getByRole("switch", { name: /Templates/ }).click()
  await settings.getByRole("button", { name: /^Close/ }).click()
  await expect(page.getByRole("button", { name: COMMAND })).toHaveCount(0)
  await sidebar(page).getByRole("button", { name: "New file" }).click()
  await expect(page.getByRole("menuitem", { name: "Typst note" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: COMMAND })).toHaveCount(0)
})
