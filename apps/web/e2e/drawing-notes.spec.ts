import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({
  enabledPlugins: ["image", "code", "markdown", "excalidraw"],
})

const PLAN = "Plan.excalidraw"

const TEXT = {
  id: "t1",
  type: "text",
  x: 0,
  y: 0,
  width: 160,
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
  link: "[[Ideas]]",
  locked: false,
  text: "a sketched milestone",
  originalText: "a sketched milestone",
  fontSize: 20,
  fontFamily: 5,
  textAlign: "left",
  verticalAlign: "top",
  containerId: null,
  autoResize: true,
  lineHeight: 1.25,
}

const drawing = (elements: unknown[] = [], extra: object = {}) =>
  JSON.stringify(
    {
      type: "excalidraw",
      version: 2,
      source: "https://excalidraw.com",
      ...extra,
      elements,
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    },
    null,
    2,
  )

const frameOf = (page: Page) =>
  page.frameLocator('iframe[title="Drawing (Excalidraw)"]')
const canvasOf = (page: Page) => frameOf(page).locator("canvas.interactive")

async function start(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, ...files })
  await openBrowserVault(page)
}

const openNote = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()

/** The panel, opened from the menu in the drawing's canvas. */
async function openProperties(page: Page) {
  await expect(canvasOf(page)).toBeVisible()
  await frameOf(page).getByTestId("main-menu-trigger").click()
  await frameOf(page).getByRole("button", { name: "Properties" }).click()
  const panel = page.getByRole("dialog", { name: "Drawing properties" })
  await expect(panel).toBeVisible()
  return panel
}

/** Draws a rectangle at the bottom right, clear of the panel. */
async function drawRectangle(page: Page) {
  const box = await canvasOf(page).boundingBox()
  if (!box) throw new Error("the canvas has no box")
  const [x, y] = [box.x + box.width - 200, box.y + box.height - 200]
  await page.mouse.click(x, y)
  await page.keyboard.press("r")
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 90, y + 60, { steps: 8 })
  await page.mouse.up()
}

type File = {
  properties?: Record<string, unknown>
  elements: { type: string; link?: string }[]
}
const readPlan = async (page: Page) =>
  JSON.parse((await readBrowserVault(page, PLAN)) ?? "null") as File
const saved = (page: Page) => async () => {
  // Nothing can be read of a file that is being written.
  const file = (await readPlan(page)) as File | null
  return {
    properties: file?.properties,
    elements: file?.elements.map(({ type }) => type),
  }
}

test("a drawing's menu shows its properties, which are edited while one draws", async ({
  page,
}) => {
  await start(page, { [PLAN]: drawing() })
  await openNote(page, "Plan")

  // Drawing alone adds no entry.
  await expect(canvasOf(page)).toBeVisible()
  await drawRectangle(page)
  await expect.poll(saved(page)).toEqual({ elements: ["rectangle"] })
  expect("properties" in (await readPlan(page))).toBe(false)

  const panel = await openProperties(page)
  await panel.getByLabel("New property name").fill("title")
  await panel.getByLabel("New property value").fill("The plan")
  await panel.getByLabel("New property value").press("Enter")
  await expect(panel.getByLabel("title", { exact: true })).toHaveValue(
    "The plan",
  )
  await panel.getByLabel("New property name").fill("tags")
  await panel.getByLabel("New property value").fill("a, b")
  await panel.getByLabel("New property value").press("Enter")
  // At once, with both edits on their way to the file.
  await drawRectangle(page)
  await expect.poll(saved(page)).toEqual({
    properties: { title: "The plan", tags: ["a", "b"] },
    elements: ["rectangle", "rectangle"],
  })
  await expect(panel).toBeVisible()

  // An edit left for the canvas is saved, and so is what is drawn next.
  await panel.getByLabel("title", { exact: true }).fill("The new plan")
  await drawRectangle(page)
  await expect.poll(saved(page)).toEqual({
    properties: { title: "The new plan", tags: ["a", "b"] },
    elements: ["rectangle", "rectangle", "rectangle"],
  })

  await panel.getByRole("button", { name: "Remove tags" }).click()
  await panel.getByRole("button", { name: "Remove title" }).click()
  await expect
    .poll(saved(page))
    .toEqual({ elements: ["rectangle", "rectangle", "rectangle"] })
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
})

test("closing a drawing right after both kinds of edit keeps both, and Excalidraw opens the file", async ({
  page,
}) => {
  await start(page, {
    [PLAN]: drawing([TEXT], { properties: { title: "Old" } }),
    "Empty.excalidraw": drawing(),
  })
  await openNote(page, "Plan")
  const panel = await openProperties(page)
  await drawRectangle(page)
  await panel.getByLabel("title", { exact: true }).fill("New")
  await page.getByRole("button", { name: `Close ${PLAN}` }).click()
  await expect(page.getByRole("tab", { name: PLAN })).toHaveCount(0)
  expect(await saved(page)()).toEqual({
    properties: { title: "New" },
    elements: ["text", "rectangle"],
  })

  // Excalidraw's own import, as on excalidraw.com: a file dropped on a canvas.
  const text = await readBrowserVault(page, PLAN)
  await openNote(page, "Empty")
  await expect(canvasOf(page)).toBeVisible()
  await canvasOf(page).evaluate((canvas, dropped) => {
    const data = new DataTransfer()
    data.items.add(
      new File([dropped], "Plan.excalidraw", { type: "application/json" }),
    )
    for (const type of ["dragover", "drop"])
      canvas.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: data,
        }),
      )
  }, text ?? "")
  await expect
    .poll(async () => {
      const file = JSON.parse(
        (await readBrowserVault(page, "Empty.excalidraw")) ?? "null",
      ) as File
      return file.elements.map(({ type }) => type)
    })
    .toEqual(["text", "rectangle"])
})

test("a drawing links as any note does, and a rename changes only its links", async ({
  page,
}) => {
  const text = drawing([TEXT], { properties: { up: "[[Ideas]]" } })
  await start(page, { [PLAN]: text, "Ideas.md": "To [[Plan]]\n" })

  await openNote(page, "Ideas")
  await expect(page.locator(".cm-content:visible")).toContainText("Plan")
  await page.getByRole("tab", { name: "Backlinks" }).click()
  const tool = page.getByRole("region", { name: "Backlinks" })
  await tool.getByRole("button", { name: "Plan", exact: true }).click()
  await expect(canvasOf(page)).toBeVisible()
  // The tool follows the drawing, which the other note links to.
  await expect(
    tool.getByRole("button", { name: "Ideas", exact: true }),
  ).toBeVisible()

  await page.getByRole("tab", { name: "Files", exact: true }).click()
  const tree = sidebar(page)
  await tree.getByRole("button", { name: "Rename Ideas" }).click()
  const field = tree.getByRole("textbox", { name: "New name for Ideas" })
  await field.fill("Thoughts")
  await field.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Update links?" })
  await dialog
    .getByRole("button", { name: "Update links", exact: true })
    .click()
  const renamed = text.replaceAll("[[Ideas]]", "[[Thoughts]]")
  await expect.poll(() => readBrowserVault(page, PLAN)).toBe(renamed)

  // The open page has the new link: its next save keeps it.
  await expect(canvasOf(page)).toBeVisible()
  await drawRectangle(page)
  await expect.poll(saved(page)).toEqual({
    properties: { up: "[[Thoughts]]" },
    elements: ["text", "rectangle"],
  })
  expect((await readPlan(page)).elements[0]?.link).toBe("[[Thoughts]]")
})

test("quick open and search find a drawing by its names and text", async ({
  page,
}) => {
  await start(page, {
    [PLAN]: drawing([TEXT], {
      properties: { title: "Roadmap", aliases: ["Way ahead"] },
    }),
    "Home.typ": "= Home\n",
  })
  for (const name of ["Plan", "Roadmap", "Way ahead"]) {
    await page.keyboard.press("Control+o")
    const quickOpen = page.getByRole("dialog", { name: "Quick open" })
    await quickOpen.getByLabel("Filter notes").fill(name)
    await expect(
      quickOpen.getByRole("button", { name: /Roadmap/ }),
    ).toBeVisible()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("tab", { name: PLAN })).toBeVisible()
    await page.getByRole("button", { name: `Close ${PLAN}` }).click()
  }

  await page.getByRole("tab", { name: "Search", exact: true }).click()
  const tool = page.getByRole("region", { name: "Search", exact: true })
  await tool.getByLabel("Search notes").fill("milestone")
  await tool.getByRole("button", { name: /Plan.*sketched milestone/ }).click()
  await expect(canvasOf(page)).toBeVisible()
})

test("a drawing that cannot be read is listed and said to be broken, and stays as it is", async ({
  page,
}) => {
  const broken = '{"type":"excalidraw","elements":[{"link":"[[Ideas]]"'
  await start(page, { [PLAN]: broken, "Ideas.md": "Ideas\n" })
  await openNote(page, "Plan")
  await expect(frameOf(page).getByRole("alert")).toContainText(
    "not an Excalidraw drawing",
  )
  await page.getByRole("button", { name: `Close ${PLAN}` }).click()
  expect(await readBrowserVault(page, PLAN)).toBe(broken)
})
