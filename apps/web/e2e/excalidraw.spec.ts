import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { splitWithTab } from "./tab-drag.ts"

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

  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()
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

test("a drawing only scrolled, zoomed or selected in has nothing to save", async ({
  page,
}) => {
  // What the drawing tells the app of its edits.
  await page.addInitScript(() => {
    if (window !== window.top) return
    const told: unknown[] = []
    Object.assign(window, { told })
    window.addEventListener("message", ({ data }) => {
      if (data?.event === "drawing.saves") told.push(data.unsaved)
    })
  })
  const told = () =>
    page.evaluate(() => (window as unknown as { told: unknown[] }).told)
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Plan.excalidraw": JSON.stringify({
      ...JSON.parse(EMPTY),
      elements: [{ ...RECTANGLE, backgroundColor: "#ffc9c9" }],
    }),
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()
  const canvas = frameOf(page).locator("canvas.interactive")
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the canvas has no box")

  // The drawing opens with its one element in the middle.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(
    frameOf(page).getByRole("button", { name: "Delete" }),
  ).toBeVisible()
  await page.mouse.wheel(0, 60)
  await page.keyboard.down("Control")
  await page.mouse.wheel(0, 60)
  await page.keyboard.up("Control")
  await expect(frameOf(page).locator(".reset-zoom-button")).not.toHaveText(
    "100%",
  )
  expect(await told()).toEqual([])

  // An edit is still told of, and saved.
  await page.keyboard.press("Delete")
  await expect.poll(told).toEqual([true, false])
  expect(
    JSON.parse((await readBrowserVault(page, "Plan.excalidraw")) ?? "{}")
      .elements,
  ).toEqual([])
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
  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()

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

  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()
  await expect(frameOf(page).locator("canvas.interactive")).toBeVisible()
  expect(await elements()).toEqual(["rectangle"])
  expect(violations).toEqual([])
})

test("a drawing that cannot be saved says so until its edits are undone, or saved", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Plan.excalidraw": EMPTY,
  })
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()
  await expect(frameOf(page).locator("canvas.interactive")).toBeVisible()
  await frameOf(page)
    .locator("body")
    .evaluate(() => {
      const { vault } = (
        window as unknown as { rocky: { vault: Record<string, unknown> } }
      ).rocky
      const write = vault.write as (...args: unknown[]) => Promise<void>
      // The page tries again by itself as the notice resizes it: the disk has
      // room only once the app asks for a save.
      let room = false
      vault.write = async (...args: unknown[]) => {
        // Every listener has heard of the request by then.
        await new Promise((resolve) => setTimeout(resolve))
        if (!room) throw new Error("disk full")
        return write(...args)
      }
      const letWrite = () =>
        window.addEventListener("message", ({ data }) => {
          if (data?.event === "drawing.flush") room = true
        })
      Object.assign(window, { letWrite })
    })

  await drawRectangle(page)
  const strip = page.getByRole("alert")
  await expect(strip).toContainText("Could not save: disk full")
  await page.keyboard.press("Control+z")
  await expect(strip).toHaveCount(0)

  await page.keyboard.press("Control+Shift+z")
  await expect(strip).toContainText("Could not save: disk full")
  await frameOf(page)
    .locator("body")
    .evaluate(() => (window as unknown as { letWrite: () => void }).letWrite())
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(strip).toHaveCount(0)
  expect(await readBrowserVault(page, "Plan.excalidraw")).toContain("rectangle")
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
  await sidebar(page).getByRole("button", { name: "Plan", exact: true }).click()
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
      name: "Untitled",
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

const picture = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${color}"/></svg>`

test("a drawing in a note shows a picture of the vault again as it changes", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "markdown", "excalidraw"],
    }),
    "Sketch.md": DRAWING_NOTE.replace("$$x^2$$", "[[picture.svg]]"),
    "picture.svg": picture("#ff0000"),
  })
  await openBrowserVault(page)
  await sidebar(page)
    .getByRole("button", { name: "Sketch", exact: true })
    .click()

  const canvas = frameOf(page).locator("canvas.static")
  /** How many of the drawing's pixels are plain red, and plain blue. */
  const pixels = () =>
    canvas.evaluate((element) => {
      const { width, height } = element as HTMLCanvasElement
      const { data } = (element as HTMLCanvasElement)
        .getContext("2d")!
        .getImageData(0, 0, width, height)
      const found = { red: false, blue: false }
      for (let at = 0; at < data.length; at += 4) {
        if (data[at + 1]! > 9) continue
        if (data[at]! > 245 && data[at + 2]! < 9) found.red = true
        if (data[at]! < 9 && data[at + 2]! > 245) found.blue = true
      }
      return found
    })
  await expect.poll(pixels).toEqual({ red: true, blue: false })

  // The drawing is opened anew, in another frame: looking into the old one as
  // it goes would fail.
  const old = await page
    .locator('iframe[title="Drawing (Excalidraw)"]')
    .elementHandle()
  await seedBrowserVault(page, { "picture.svg": picture("#0000ff") })
  await old?.waitForElementState("hidden")
  await expect.poll(pixels).toEqual({ red: false, blue: true })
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

/** A box with a link, `at` from the middle of the drawing. */
const linked = (id: string, at: [number, number], link: string) => ({
  ...RECTANGLE,
  id,
  x: at[0] * 200 - 80,
  y: at[1] * 100 - 40,
  width: 160,
  height: 80,
  backgroundColor: "#ffc9c9",
  link,
})
const LINKS = {
  type: "excalidraw",
  version: 2,
  elements: [
    linked("wiki", [-1, -1], "[[Plan of work#Next|the plan]]"),
    linked("path", [0, -1], "../Other%20note.md"),
    linked("web", [1, -1], "https://example.com/page"),
    linked("script", [-1, 1], "javascript:parent.postMessage(1)"),
    linked("file", [0, 1], "file:///etc/passwd"),
    linked("missing", [1, 1], "[[Nothing here]]"),
  ],
  appState: { viewBackgroundColor: "#ffffff" },
}

async function openLinks(page: Page, name: string, text: string) {
  await page
    .context()
    .route("https://example.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Web</title>" }),
    )
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown", "excalidraw"],
    }),
    [`Sketches/${name}`]: text,
    "Other note.md": "The other note\n",
    "Work/Plan of work.md": "The plan\n\n# Next\n\nMore\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  const canvas = frameOf(page).locator("canvas.interactive")
  return {
    canvas,
    open: async () => {
      await sidebar(page)
        .getByRole("button", { name: name.replace(/\.\w+$/, ""), exact: true })
        .click()
      await expect(canvas).toBeVisible()
      // The drawing is fitted to the page once it is there.
      await page.waitForTimeout(500)
    },
  }
}

test("a link in a drawing kept in a note opens as one in a note does", async ({
  page,
}) => {
  const note = DRAWING_NOTE.replace(
    /(```json\n).*(\n```)/,
    (_, before: string, after: string) =>
      `${before}${JSON.stringify(LINKS)}${after}`,
  )
  const { canvas, open } = await openLinks(page, "Sketch.md", note)
  // Where the drawing's middle is, also once the panel is narrower.
  let middle: { x: number; y: number } | undefined
  const click = async (x: number, y: number, modifiers?: "Control"[]) => {
    if (!middle) {
      const box = await canvas.boundingBox()
      if (!box) throw new Error("the canvas has no box")
      middle = { x: box.width / 2, y: box.height / 2 }
    }
    await canvas.click({
      position: { x: middle.x + x * 200, y: middle.y + y * 100 },
      modifiers,
    })
  }
  const text = page.locator(".cm-content:visible")

  await open()
  await click(-1, -1)
  await expect(page.getByRole("tab", { name: "Plan of work.md" })).toBeVisible()
  await expect(text).toContainText("The plan")

  await open()
  await click(0, -1)
  await expect(text).toHaveText("The other note")

  await open()
  const popup = page.waitForEvent("popup")
  await click(1, -1)
  const web = await popup
  await expect(web).toHaveURL("https://example.com/page")
  expect(await web.evaluate(() => window.opener)).toBeNull()
  await web.close()

  // Refused, and nothing opens.
  const pages = page.context().pages().length
  await click(-1, 1)
  await click(0, 1)
  await click(1, 1)
  await expect(page.getByText(/Nothing in the vault matches/)).toBeVisible()
  expect(page.context().pages()).toHaveLength(pages)
  await expect(canvas).toBeVisible()

  // In a tab of its own, with the drawing still open.
  await click(0, -1, ["Control"])
  await expect(text).toHaveText("The other note")
  await expect(page.getByRole("tab", { name: "Sketch.md" })).toBeVisible()

  // The drawing's own panel takes the next one, although the other had focus.
  // With twice the room, so that the drawing is as large in its half.
  await page.setViewportSize({ width: 2400, height: 720 })
  await splitWithTab(page, "Other note.md")
  await expect(canvas).toBeVisible()
  // The drawing is fitted to the page once it is there.
  await page.waitForTimeout(500)
  middle = undefined
  await click(-1, -1)
  await expect(
    page
      .getByRole("region", { name: "Panel 1" })
      .getByRole("tab", { name: "Plan of work.md" }),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Sketches/Sketch.md")).toBe(note)
})

test("a link in a drawing file opens too", async ({ page }) => {
  const { canvas, open } = await openLinks(
    page,
    "Sketch.excalidraw",
    JSON.stringify(LINKS),
  )
  await open()
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the canvas has no box")
  // While it is edited, the link is the mark at the box's top right corner.
  const [x, y] = [box.width / 2 + 88, box.height / 2 - 148]
  await canvas.hover({ position: { x, y } })
  await canvas.click({ position: { x, y } })
  await expect(page.locator(".cm-content:visible")).toHaveText("The other note")
})
