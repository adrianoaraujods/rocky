import { devices, type Locator, type Page } from "@playwright/test"

import {
  openBrowserVault,
  openKept,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const PLAN = "Plan.excalidraw"
const EMPTY = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "rocky",
  elements: [],
  appState: {},
  files: {},
})

type Element = {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  angle: number
  link: string | null
  fileId: string
  customData?: unknown
}
type File = {
  elements: Element[]
  files: Record<string, { dataURL: string; mimeType: string }>
}

const formula = (source: string) => ({
  rocky: { formula: { language: "latex", source } },
})

async function start(page: Page, files: Record<string, string> = {}) {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown", "excalidraw"],
    }),
    [PLAN]: EMPTY,
    ...files,
  })
  // On a phone the picker is in the drawer; the server's helper opens it.
  if (
    !process.env.ROCKY_SERVER_E2E_VAULT &&
    (page.viewportSize()?.width ?? 0) <= 640
  )
    await page.getByRole("button", { name: "Open sidebar" }).click()
  await openBrowserVault(page)
}

const frameOf = (page: Page) =>
  page.frameLocator('iframe[title="Drawing (Excalidraw)"]:visible')
const canvasOf = (page: Page) => frameOf(page).locator("canvas.interactive")

async function openDrawing(page: Page, name = "Plan") {
  await openKept(page, name)
  await expect(canvasOf(page)).toBeVisible()
}

/** The middle of the drawing, where a new formula is, and one just opened. */
async function middle(page: Page) {
  const box = await canvasOf(page).boundingBox()
  if (!box) throw new Error("the canvas has no box")
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function doubleClickMiddle(page: Page) {
  const { x, y } = await middle(page)
  await page.mouse.dblclick(x, y)
}

const box = (page: Page, title = "Insert formula") =>
  page.getByRole("dialog", { name: title })
const field = (page: Page) => page.getByRole("textbox", { name: "LaTeX" })

/** Picks an item of the drawing's own menu. */
async function menu(page: Page, item: string) {
  await frameOf(page).getByTestId("main-menu-trigger").click()
  await frameOf(page).getByText(item, { exact: true }).click()
}

async function insert(page: Page, source: string) {
  await menu(page, "Insert formula")
  await expect(field(page)).toBeFocused()
  await page.keyboard.insertText(source)
  await page.keyboard.press("Control+Enter")
  await expect(box(page)).toHaveCount(0)
}

async function read(page: Page, path = PLAN): Promise<File> {
  return JSON.parse((await readBrowserVault(page, path)) ?? "{}")
}

/** The sources of the formulas in a drawing's file. */
const sources = async (page: Page, path = PLAN) =>
  (await read(page, path)).elements.map(
    ({ customData }) =>
      (customData as ReturnType<typeof formula> | undefined)?.rocky.formula
        .source,
  )

const picture = ({ files }: File, { fileId }: Element) =>
  atob(files[fileId]?.dataURL.split(",")[1] ?? "")

/** How many pixels the user sees there are nearly black, and nearly white. */
async function seen(place: Locator) {
  const clip = await place.boundingBox()
  if (!clip) return { dark: 0, light: 0 }
  const png = (await place.page().screenshot({ clip })).toString("base64")
  return place.page().evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const image = await createImageBitmap(new Blob([bytes]))
    const canvas = document.createElement("canvas")
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext("2d")!
    context.drawImage(image, 0, 0)
    const pixels = context.getImageData(0, 0, image.width, image.height).data
    const found = { dark: 0, light: 0 }
    for (let at = 0; at < pixels.length; at += 4) {
      const all = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!]
      if (all.every((one) => one < 70)) found.dark++
      if (all.every((one) => one > 190)) found.light++
    }
    return found
  }, png)
}

test("a formula is written with a preview, and one undo takes it back", async ({
  page,
}) => {
  await start(page)
  await openDrawing(page)
  await menu(page, "Insert formula")
  await expect(field(page)).toBeFocused()
  const preview = box(page).getByRole("region", { name: "Preview" })
  const insertIt = box(page).getByRole("button", {
    name: "Insert",
    exact: true,
  })
  await expect(insertIt).toBeDisabled()

  await page.keyboard.type("x^2")
  await expect(preview.locator(".katex-html")).toHaveText("x2")
  await page.keyboard.type("+\\frac{a")
  await expect(box(page).getByRole("status")).toContainText("expected '}'")
  await expect(insertIt).toBeDisabled()
  await page.keyboard.press("Control+Enter")
  await expect(field(page)).toHaveValue("x^2+\\frac{a")
  await page.keyboard.type("}{b}")
  await expect(box(page).getByRole("status")).toBeEmpty()
  await expect(preview.locator(".mfrac").first()).toBeVisible()

  // To the button and back into the drawing, by the keyboard alone.
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  await expect(insertIt).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(box(page)).toHaveCount(0)
  await expect.poll(() => sources(page)).toEqual(["x^2+\\frac{a}{b}"])

  const file = await read(page)
  const [element] = file.elements
  expect(element).toMatchObject({
    type: "image",
    status: "saved",
    customData: formula("x^2+\\frac{a}{b}"),
  })
  // Shapes alone: a picture can load no font, and nothing in it can run.
  const svg = picture(file, element!)
  expect(svg).toMatch(/^<svg [^>]*viewBox=/)
  expect(svg).toContain("<path")
  expect(svg).not.toMatch(/foreignObject|<text|<style|<script|NaN|href/)
  // Letters as large as a text's: an x is about 9 wide, the line under a too.
  expect(element!.height).toBeGreaterThan(30)
  expect(element!.height).toBeLessThan(60)

  await expect
    .poll(async () => (await seen(canvasOf(page))).dark)
    .toBeGreaterThan(50)
  await page.keyboard.press("Control+z")
  await expect.poll(() => sources(page)).toEqual([])
  await page.keyboard.press("Control+Shift+z")
  await expect.poll(() => sources(page)).toEqual(["x^2+\\frac{a}{b}"])
})

test("a formula is inserted from the command palette while a drawing is in use", async ({
  page,
}) => {
  await start(page, { "Idea.md": "Idea\n" })
  await openKept(page, "Idea")
  const command = page.getByRole("button", { name: /Insert formula/ })
  await page.keyboard.press("Control+p")
  await expect(command).toBeDisabled()
  await page.keyboard.press("Escape")

  await openDrawing(page)
  await page.keyboard.press("Control+p")
  await page.keyboard.type("Insert formula")
  await expect(command).toBeEnabled()
  await page.keyboard.press("Enter")
  await expect(field(page)).toBeFocused()
  await page.keyboard.type("e^x")
  await box(page).getByRole("button", { name: "Insert", exact: true }).click()
  await expect.poll(() => sources(page)).toEqual(["e^x"])
})

test("a formula is edited where it is, at its scale, and cancelling changes nothing", async ({
  page,
}) => {
  await start(page)
  await openDrawing(page)
  await insert(page, "x")
  await expect.poll(() => sources(page)).toEqual(["x"])
  await page.getByRole("button", { name: `Close ${PLAN}` }).click()
  await expect(page.locator("iframe")).toHaveCount(0)

  // Turned upside down, three times as large, and with a link.
  const file = await read(page)
  const old = file.elements[0]!
  const natural = { width: old.width, height: old.height }
  Object.assign(old, {
    width: natural.width * 3,
    height: natural.height * 3,
    angle: Math.PI,
    link: "[[Idea]]",
  })
  const written = JSON.stringify(file)
  await seedBrowserVault(page, { [PLAN]: written })
  await openDrawing(page)

  await doubleClickMiddle(page)
  await expect(box(page, "Edit formula")).toBeVisible()
  await expect(field(page)).toHaveValue("x")
  await field(page).fill("y")
  await page.keyboard.press("Escape")
  await expect(box(page, "Edit formula")).toHaveCount(0)

  // Again with Enter: it is still selected. The same text is no edit.
  await page.keyboard.press("Enter")
  await expect(field(page)).toBeFocused()
  await page.keyboard.press("Control+Enter")
  await expect(box(page, "Edit formula")).toHaveCount(0)
  await page.waitForTimeout(1000)
  expect(await readBrowserVault(page, PLAN)).toBe(written)

  await page.keyboard.press("Enter")
  await field(page).fill("\\frac{x+y+z}{2}")
  await box(page, "Edit formula").getByRole("button", { name: "Save" }).click()
  await expect.poll(() => sources(page)).toEqual(["\\frac{x+y+z}{2}"])
  const edited = await read(page)
  const now = edited.elements[0]!
  expect(now).toMatchObject({ id: old.id, angle: Math.PI, link: "[[Idea]]" })
  // Its first corner, at the bottom right as it is turned.
  expect(now.x + now.width).toBeCloseTo(old.x + old.width, 3)
  expect(now.y + now.height).toBeCloseTo(old.y + old.height, 3)
  const [, , width = 0, height = 0] = /viewBox="([^"]*)"/
    .exec(picture(edited, now))![1]!
    .split(" ")
    .map(Number)
  expect(now.width / width).toBeCloseTo(3, 3)
  expect(now.height / height).toBeCloseTo(3, 3)

  await page.keyboard.press("Control+z")
  await expect.poll(() => sources(page)).toEqual(["x"])
  expect((await read(page)).elements[0]).toMatchObject({
    x: old.x,
    y: old.y,
    width: old.width,
    height: old.height,
    fileId: old.fileId,
  })
})

test("a copied formula can be edited, in its drawing and in another", async ({
  page,
}) => {
  await start(page, { "Other.excalidraw": EMPTY })
  await openDrawing(page)
  await insert(page, "a+b")
  await expect.poll(() => sources(page)).toEqual(["a+b"])
  await page.keyboard.press("Control+c")
  const { x, y } = await middle(page)
  await page.mouse.move(x, y + 150)
  await page.keyboard.press("Control+v")
  await expect.poll(() => sources(page)).toEqual(["a+b", "a+b"])
  // The copy is what is selected.
  await page.keyboard.press("Enter")
  await field(page).fill("c")
  await page.keyboard.press("Control+Enter")
  await expect.poll(() => sources(page)).toEqual(["a+b", "c"])

  await openDrawing(page, "Other")
  const at = await middle(page)
  await page.mouse.click(at.x, at.y)
  await page.keyboard.press("Control+v")
  await expect.poll(() => sources(page, "Other.excalidraw")).toEqual(["a+b"])
  const file = await read(page, "Other.excalidraw")
  expect(picture(file, file.elements[0]!)).toContain("<path")
  await page.keyboard.press("Enter")
  await expect(field(page)).toHaveValue("a+b")
})

test("a formula shows in the drawing and where it is embedded, on a light and a dark page", async ({
  page,
}) => {
  await start(page, { "Uses.md": "![[Plan]]\n" })
  await openDrawing(page)
  // Wide lines, whose colour is not blurred.
  await insert(page, "\\rule{5em}{2em}")
  await expect.poll(() => sources(page)).toHaveLength(1)
  await page.getByRole("button", { name: `Close ${PLAN}` }).click()

  await openKept(page, "Uses")
  const embed = page.locator(".rocky-markdown-embed img:visible")
  await expect.poll(async () => (await seen(embed)).dark).toBeGreaterThan(3000)
  const toDark = page.getByRole("button", { name: "Switch to dark theme" })
  await toDark.click()
  await expect.poll(async () => (await seen(embed)).light).toBeGreaterThan(3000)

  await openDrawing(page)
  const { x, y } = await middle(page)
  const middleOf = async () => {
    const clip = { x: x - 40, y: y - 15, width: 80, height: 30 }
    const png = await page.screenshot({ clip })
    return page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const image = await createImageBitmap(new Blob([bytes]))
      const context = new OffscreenCanvas(80, 30).getContext("2d")!
      context.drawImage(image, 0, 0)
      return context.getImageData(40, 15, 1, 1).data[0]!
    }, png.toString("base64"))
  }
  await expect.poll(middleOf).toBeGreaterThan(190)
  await page.getByRole("button", { name: "Switch to light theme" }).click()
  await expect.poll(middleOf).toBeLessThan(70)
})

test("what LaTeX from a file says is only drawn", async ({ page }) => {
  const asked: string[] = []
  page.on("request", (request) => asked.push(request.url()))
  await start(page)
  await openDrawing(page)
  await insert(
    page,
    "\\text{<img src=x onerror=alert(1)> Привет \\&}\\href{javascript:alert(1)}{x}\\includegraphics{https://example.com/a.png}",
  )
  await expect.poll(() => sources(page)).toHaveLength(1)
  const file = await read(page)
  const svg = picture(file, file.elements[0]!)
  const names = await page.evaluate((text) => {
    const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0))
    const parsed = new DOMParser().parseFromString(
      new TextDecoder().decode(bytes),
      "image/svg+xml",
    )
    return [...parsed.querySelectorAll("*")].map((one) => one.localName)
  }, svg)
  expect([...new Set(names)].toSorted()).toEqual(["path", "svg", "text"])
  expect(svg).not.toContain("javascript")
  expect(asked.filter((url) => url.includes("example.com"))).toEqual([])
})

test("an arrow follows the formula it points at as that grows", async ({
  page,
}) => {
  await start(page)
  await openDrawing(page)
  await insert(page, "x")
  await expect.poll(() => sources(page)).toEqual(["x"])
  const { x, y } = await middle(page)
  await page.keyboard.press("a")
  await page.mouse.move(x + 250, y)
  await page.mouse.down()
  await page.mouse.move(x + 12, y, { steps: 12 })
  await page.mouse.up()
  const gap = async () => {
    const [shape, arrow] = (await read(page)).elements as [
      Element,
      Element & { points: [number, number][]; endBinding: unknown },
    ]
    if (!arrow?.endBinding) return undefined
    return arrow.x + arrow.points.at(-1)![0] - shape.x - shape.width
  }
  await expect.poll(gap).toBeDefined()
  const before = (await gap())!
  await page.keyboard.press("Escape")
  await page.mouse.dblclick(x, y)
  await field(page).fill("x+y+z")
  await page.keyboard.press("Control+Enter")
  await expect.poll(() => sources(page)).toContain("x+y+z")
  expect(await gap()).toBeCloseTo(before, 3)
  await page.keyboard.press("Control+z")
  await expect.poll(() => sources(page)).toContain("x")
  expect(await gap()).toBeCloseTo(before, 3)
})

test("a formula in a drawing that is only shown cannot be edited", async ({
  page,
}) => {
  const id = "a".repeat(40)
  const element = {
    id: "f1",
    type: "image",
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    angle: 0,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 0,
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
    fileId: id,
    status: "saved",
    scale: [1, 1],
    crop: null,
    customData: formula("x^2"),
  }
  const note = `---
excalidraw-plugin: parsed
---
## Embedded Files
${id}: $$\\left(\\begin{matrix}1\\\\2\\\\3\\end{matrix}\\right)$$

%%
## Drawing
\`\`\`json
${JSON.stringify({ type: "excalidraw", elements: [element], appState: {} })}
\`\`\`
%%
`
  await start(page, { "Sketch.md": note })
  await openDrawing(page, "Sketch")
  // The formula is there, drawn with KaTeX's letters.
  await expect
    .poll(async () => (await seen(canvasOf(page))).dark)
    .toBeGreaterThan(200)
  await doubleClickMiddle(page)
  await page.keyboard.press("Enter")
  await page.waitForTimeout(500)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(frameOf(page).getByText("Insert formula")).toHaveCount(0)
  await page.getByRole("tab", { name: "Sketch.md" }).click()
  await page.keyboard.press("Control+p")
  await expect(
    page.getByRole("button", { name: /Insert formula/ }),
  ).toBeDisabled()
})

test.describe("on a phone", () => {
  const { viewport, deviceScaleFactor, hasTouch, userAgent } =
    devices["Pixel 7"]
  test.use({ viewport, deviceScaleFactor, hasTouch, userAgent })

  test("a formula is written, and a double tap edits it", async ({ page }) => {
    await start(page)
    await sidebar(page).getByRole("button", { name: "Plan", exact: true }).tap()
    await expect(canvasOf(page)).toBeVisible()
    await frameOf(page).getByTestId("main-menu-trigger").tap()
    await frameOf(page).getByText("Insert formula", { exact: true }).tap()
    await expect(field(page)).toBeFocused()
    await field(page).fill("\\sum_{i=0}^{n} i^2")
    const insertIt = box(page).getByRole("button", {
      name: "Insert",
      exact: true,
    })
    // All of the box is on the screen.
    for (const part of [field(page), insertIt])
      await expect(part).toBeInViewport({ ratio: 1 })
    await insertIt.tap()
    await expect.poll(() => sources(page)).toEqual(["\\sum_{i=0}^{n} i^2"])

    const { x, y } = await middle(page)
    await page.touchscreen.tap(x, y)
    await page.touchscreen.tap(x, y)
    await expect(box(page, "Edit formula")).toBeVisible()
    await field(page).fill("z")
    await box(page, "Edit formula").getByRole("button", { name: "Save" }).tap()
    await expect.poll(() => sources(page)).toEqual(["z"])
  })
})
