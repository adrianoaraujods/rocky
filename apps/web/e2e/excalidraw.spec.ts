import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "excalidraw"] })

const EMPTY = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "rocky",
  elements: [],
  appState: {},
  files: {},
})

const RECTANGLE = {
  id: "r1",
  type: "rectangle",
  x: 40,
  y: 40,
  width: 120,
  height: 80,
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
}

/** A note of Obsidian's Excalidraw plugin, with its drawing not compressed. */
const DRAWING_NOTE = `---

excalidraw-plugin: parsed
tags: [excalidraw]

---
# Excalidraw Data

## Embedded Files
${"a".repeat(40)}: $$x^2$$

%%
## Drawing
\`\`\`json
${JSON.stringify({
  type: "excalidraw",
  version: 2,
  elements: [
    RECTANGLE,
    {
      ...RECTANGLE,
      id: "f1",
      type: "image",
      width: 40,
      height: 40,
      fileId: "a".repeat(40),
      status: "pending",
      scale: [1, 1],
      crop: null,
    },
  ],
  appState: { viewBackgroundColor: "#ffffff" },
})}
\`\`\`
%%
`

/** A frame's page refused something its Content-Security-Policy does not allow. */
function policyViolations(page: Page): string[] {
  const violations: string[] = []
  page.on("console", (message) => {
    // The CJK fonts (Xiaolai) are not bundled: Excalidraw looks for them on a
    // CDN, which the policy blocks, and text in them uses a system font.
    if (
      /Content Security Policy|Refused to/i.test(message.text()) &&
      !message.text().includes("/fonts/Xiaolai/")
    ) {
      violations.push(message.text())
    }
  })
  return violations
}

const frameOf = (page: Page) =>
  page.frameLocator('iframe[title="Drawing (Excalidraw)"]')

/** Draws a rectangle on the canvas, with the tool's key and a drag. */
async function drawRectangle(page: Page) {
  const canvas = frameOf(page).locator("canvas.interactive")
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the canvas has no box")
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.press("r")
  // Clear of the tool's property panel, which opens on the left.
  await page.mouse.move(box.x + 500, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x + 620, box.y + 260, { steps: 8 })
  await page.mouse.up()
}

test("a drawing file opens in Excalidraw in a frame and the drawing is saved to the file", async ({
  page,
}) => {
  const violations = policyViolations(page)
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Plan.excalidraw": EMPTY,
  })
  await openBrowserVault(page)

  await sidebar(page)
    .getByRole("button", { name: "Plan.excalidraw", exact: true })
    .click()
  const frame = page.locator('iframe[title="Drawing (Excalidraw)"]')
  await expect(frame).toBeVisible()
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts")

  await drawRectangle(page)

  await expect
    .poll(async () =>
      JSON.parse(
        (await readBrowserVault(page, "Plan.excalidraw")) ?? "{}",
      ).elements?.map((element: { type: string }) => element.type),
    )
    .toEqual(["rectangle"])
  expect(violations).toEqual([])
})

test("a drawing closed right after an edit keeps the edit", async ({
  page,
}) => {
  const violations = policyViolations(page)
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Plan.excalidraw": EMPTY,
  })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Plan.excalidraw", exact: true })
    .click()

  await drawRectangle(page)
  // Well inside the frame's save delay: the host has the frame save first.
  await page.getByRole("button", { name: "Close Plan.excalidraw" }).click()
  await expect(page.getByRole("tab", { name: "Plan.excalidraw" })).toHaveCount(
    0,
  )

  const elements = async () =>
    JSON.parse(
      (await readBrowserVault(page, "Plan.excalidraw")) ?? "{}",
    ).elements?.map((element: { type: string }) => element.type)
  expect(await elements()).toEqual(["rectangle"])

  await sidebar(page)
    .getByRole("button", { name: "Plan.excalidraw", exact: true })
    .click()
  await expect(frameOf(page).locator("canvas.interactive")).toBeVisible()
  expect(await elements()).toEqual(["rectangle"])
  expect(violations).toEqual([])
})

test("an existing drawing is shown, and the New drawing command makes another in its folder", async ({
  page,
}) => {
  const violations = policyViolations(page)
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Sketches/Plan.excalidraw": JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [RECTANGLE],
      appState: {},
      files: {},
    }),
  })
  await openBrowserVault(page)
  await expandTree(page)
  await sidebar(page)
    .getByRole("button", { name: "Plan.excalidraw", exact: true })
    .click()
  await expect(frameOf(page).locator("canvas.interactive")).toBeVisible()

  await page.keyboard.press("Control+p")
  await page.getByRole("button", { name: /New drawing/ }).click()
  // Left empty, the field takes the free name it suggests.
  await sidebar(page)
    .getByRole("textbox", { name: "Drawing name" })
    .press("Enter")

  await expect(
    page.getByRole("tab", { name: "Untitled.excalidraw" }),
  ).toBeVisible()
  await expect
    .poll(() => readBrowserVault(page, "Sketches/Untitled.excalidraw"))
    .toContain('"type": "excalidraw"')
  await expect(
    sidebar(page).getByRole("button", {
      name: "Untitled.excalidraw",
      exact: true,
    }),
  ).toBeVisible()
  expect(violations).toEqual([])
})

test("the plugin is off until the vault turns it on", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Plan.excalidraw": EMPTY,
    "Idea.typ": "= Idea",
  })
  await openBrowserVault(page)

  await expect(
    sidebar(page).getByRole("button", { name: "Plan.excalidraw", exact: true }),
  ).toHaveCount(0)
  await page.keyboard.press("Control+p")
  await expect(page.getByRole("button", { name: /Quick open/ })).toBeVisible()
  await expect(page.getByRole("button", { name: /New drawing/ })).toHaveCount(0)
})

test("a drawing Obsidian keeps in a note is shown, there and where it is embedded, and never written", async ({
  page,
}) => {
  const violations = policyViolations(page)
  const uses = "Before\n\n![[Sketch]]\n\n![[Sketch|50]]\n"
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown", "excalidraw"],
    }),
    "Sketch.md": DRAWING_NOTE,
    "Uses.md": uses,
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Uses", exact: true }).click()
  const pictures = page.locator(".rocky-markdown-embed img:visible")
  await expect(pictures).toHaveCount(2)
  // The rectangle and the space around it, and as wide as the note says.
  await expect(pictures.first()).toHaveJSProperty("complete", true)
  await expect
    .poll(() =>
      pictures.evaluateAll((all) =>
        all.map((one) => Math.round(one.getBoundingClientRect().width)),
      ),
    )
    .toEqual([136, 50])

  await pictures.first().click()
  await expect(page.getByRole("tab", { name: "Sketch.md" })).toBeVisible()
  const canvas = frameOf(page).locator("canvas.interactive")
  await expect(canvas).toBeVisible()
  // A viewer has no tools, and a drag moves the page.
  await expect(frameOf(page).getByTitle(/Rectangle/)).toHaveCount(0)
  await drawRectangle(page)
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Delete")

  // A command for the text does nothing, now or once the text shows.
  await page.getByRole("tab", { name: "Sketch.md" }).click()
  await page.keyboard.press("Control+p")
  await page.getByRole("button", { name: /Insert link/ }).click()

  await page.getByRole("button", { name: "Source", exact: true }).click()
  await expect(
    page.getByRole("dialog", { name: "Link to a file" }),
  ).toHaveCount(0)
  await expect(page.locator(".cm-content:visible")).toContainText(
    "excalidraw-plugin: parsed",
  )
  await expect(canvas).toHaveCount(0)
  await page.getByRole("button", { name: "Live preview" }).click()
  await expect(canvas).toBeVisible()

  await page.getByRole("button", { name: "Close Sketch.md" }).click()
  expect(await readBrowserVault(page, "Sketch.md")).toBe(DRAWING_NOTE)
  expect(await readBrowserVault(page, "Uses.md")).toBe(uses)
  expect(violations).toEqual([])
})

test("with the plugin off, a drawing in a note is its text, and a link where it is embedded", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({ enabledPlugins: ["markdown"] }),
    "Sketch.md": DRAWING_NOTE,
    "Uses.md": "![[Sketch]]\n",
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Uses", exact: true }).click()
  const embed = page.locator(".rocky-markdown-embed")
  await expect(embed).toHaveText("Sketch")
  await embed.getByRole("link").click()
  await expect(page.locator(".cm-content:visible")).toContainText(
    "Excalidraw Data",
  )
  await expect(page.locator("iframe")).toHaveCount(0)
})
