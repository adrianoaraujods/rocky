// Files of the vault dropped on drawings, or inserted from their menu (#126).
import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  openKept,
  readBrowserVault,
  reloadVault,
  removeBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { dropLabel, holdTab } from "./tab-drag.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const PLAN = "Plan.excalidraw"

/** A red picture of 40 by 20 in each type that Rocky shows, but for SVG. */
const RED: Record<string, string> = {
  png: "iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAJElEQVR4nO3NMQEAAAgDILV/5xljDxRgMx1XesVisVgsFosLHjCnASdq4S4eAAAAAElFTkSuQmCC",
  jpg: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wAARCAAUACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCrRRRXOewFFFFABRRRQAUUUUAFFFFABRRRQB//2Q==",
  gif: "R0lGODdhKAAUAIEAAP8AAAAAAAAAAAAAACwAAAAAKAAUAEAIMAABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkxQDAgA7",
  webp: "UklGRk4AAABXRUJQVlA4IEIAAACQAwCdASooABQAPm02l0ikIyIhJWgAgA2JZwDPkoB+AAAr98NwAP7wm0P/5BcsLrka//yA/5Af8gP/498Ql180AAA=",
}
const bytesOf = (base64: string) => [
  ...Uint8Array.from(atob(base64), (one) => one.charCodeAt(0)),
]

const svg = (color: string, width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/></svg>`

type Element = {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  text?: string
  link: string | null
  fileId?: string
  crop?: Record<string, number> | null
  customData?: { rocky?: { file?: string } }
  isDeleted: boolean
}
type File = {
  elements: Element[]
  files: Record<string, { dataURL: string; mimeType: string }>
}

const drawing = (elements: object[] = [], files: object = {}) =>
  JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "rocky",
    elements,
    appState: {},
    files,
  })

const SHAPE = {
  angle: 0,
  strokeColor: "#1e1e1e",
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
}

/** A drawing with a picture that says it came from `file`. */
const withPicture = (file: string, color: string, extra: object = {}) =>
  drawing(
    [
      {
        ...SHAPE,
        id: "p1",
        type: "image",
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        fileId: "copy",
        status: "saved",
        scale: [1, 1],
        crop: null,
        customData: { rocky: { file } },
        ...extra,
      },
    ],
    {
      copy: {
        id: "copy",
        mimeType: "image/svg+xml",
        dataURL: `data:image/svg+xml;base64,${btoa(svg(color, 400, 200))}`,
        created: 0,
      },
    },
  )

async function start(page: Page, files: Record<string, string | number[]>) {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: [
        "image",
        "code",
        "markdown",
        "excalidraw",
        "pdf",
        "spreadsheet",
      ],
    }),
    [PLAN]: drawing(),
    ...files,
  })
  await openBrowserVault(page)
}

const frameTag = (page: Page) =>
  page.locator('iframe[title="Drawing (Excalidraw)"]:visible')
const frameOf = (page: Page) => frameTag(page).contentFrame()
const canvasOf = (page: Page) => frameOf(page).locator("canvas.interactive")
const row = (page: Page, path: string) =>
  sidebar(page).locator(`[data-path="${path}"]`)
const panels = (page: Page) => page.getByRole("region", { name: /^Panel \d+$/ })

async function openDrawing(page: Page) {
  await openKept(page, "Plan")
  await expect(canvasOf(page)).toBeVisible()
  // The drawing is fitted to the page once it is there.
  await page.waitForTimeout(500)
}

/** A place in the drawing's page, from its middle. */
async function at(page: Page, x = 0, y = 0) {
  const area = await canvasOf(page).boundingBox()
  if (!area) throw new Error("the canvas has no box")
  return { x: area.x + area.width / 2 + x, y: area.y + area.height / 2 + y }
}

/** Drags a row of the tree to a place in the window. */
async function drag(page: Page, path: string, to: { x: number; y: number }) {
  await row(page, path).hover()
  await page.mouse.down()
  await drawn(page)
  // The browser reports a drag's place on the move after it.
  await page.mouse.move(to.x - 4, to.y, { steps: 6 })
  await page.mouse.move(to.x, to.y)
}
/** A moment as a hand takes to press, in which the page is drawn. */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  )
async function drop(page: Page, path: string, x = 0, y = 0) {
  await drag(page, path, await at(page, x, y))
  await page.mouse.up()
}

async function read(page: Page): Promise<File> {
  const file = JSON.parse(
    (await readBrowserVault(page, PLAN)) || '{"elements":[],"files":{}}',
  ) as File
  return {
    ...file,
    elements: file.elements.filter(({ isDeleted }) => !isDeleted),
  }
}
const elements = async (page: Page) => (await read(page)).elements
const count = async (page: Page) => (await elements(page)).length

/** The copy that the drawing's file has of its picture `element`. */
const copyOf = ({ files }: File, element: Element | undefined) =>
  files[element?.fileId ?? ""]?.dataURL ?? ""
const svgOf = (dataURL: string) => atob(dataURL.split(",")[1] ?? "")

type Seen = {
  count: number
  x: number
  y: number
  width: number
  height: number
}

/** Where the user sees `color` in `place`, from its top left corner. */
async function seen(
  place: Locator,
  color: "red" | "blue" | "lime",
): Promise<Seen> {
  const nothing = { count: 0, x: 0, y: 0, width: 0, height: 0 }
  const clip = await place.boundingBox()
  if (!clip) return nothing
  const png = (await place.page().screenshot({ clip })).toString("base64")
  return place.page().evaluate(
    async ([data, wanted]) => {
      const bytes = Uint8Array.from(atob(data!), (c) => c.charCodeAt(0))
      const image = await createImageBitmap(new Blob([bytes]))
      const canvas = document.createElement("canvas")
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext("2d")!
      context.drawImage(image, 0, 0)
      const { data: pixels } = context.getImageData(
        0,
        0,
        image.width,
        image.height,
      )
      const strong = { red: 0, lime: 1, blue: 2 }[wanted!]
      const [xs, ys]: [number[], number[]] = [[], []]
      for (let pixel = 0; pixel < pixels.length; pixel += 4) {
        const is = [0, 1, 2].every((one) =>
          one === strong
            ? pixels[pixel + one]! > 200
            : pixels[pixel + one]! < 70,
        )
        if (!is) continue
        xs.push((pixel / 4) % image.width)
        ys.push(Math.floor(pixel / 4 / image.width))
      }
      if (xs.length === 0) return { count: 0, x: 0, y: 0, width: 0, height: 0 }
      xs.sort((a, b) => a - b)
      const [left, top] = [xs[0]!, ys[0]!]
      return {
        count: xs.length,
        x: left,
        y: top,
        width: xs[xs.length - 1]! - left + 1,
        height: ys[ys.length - 1]! - top + 1,
      }
    },
    [png, color],
  )
}
const colorIn = async (place: Locator, color: "red" | "blue" | "lime") =>
  (await seen(place, color)).count

const closeTo = (value: number, wanted: number) =>
  expect(Math.abs(value - wanted)).toBeLessThanOrEqual(3)

test("every type of image is dropped under the pointer as a picture, each one undo", async ({
  page,
}) => {
  const names = Object.keys(RED).map((type) => `One.${type}`)
  await start(page, {
    ...Object.fromEntries(
      Object.entries(RED).map(([type, data]) => [`One.${type}`, bytesOf(data)]),
    ),
    "One.jpeg": bytesOf(RED.jpg!),
    // Without a size of its own.
    "One.SVG": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><script>parent.hacked = 1</script><rect width="40" height="20" fill="#f00"/></svg>`,
  })
  names.push("One.SVG", "One.jpeg")
  await openDrawing(page)
  for (const name of names) {
    await drop(page, name, 100, -60)
    await expect.poll(() => count(page), { message: name }).toBe(1)
    const file = await read(page)
    const [element] = file.elements
    expect(element, name).toMatchObject({
      type: "image",
      width: 40,
      height: 20,
      customData: { rocky: { file: `/${name}` } },
    })
    // Its middle is where the pointer was.
    const area = (await canvasOf(page).boundingBox())!
    await expect
      .poll(() => colorIn(canvasOf(page), "red"), { message: name })
      .toBeGreaterThan(300)
    const { x, y, width, height } = await seen(canvasOf(page), "red")
    closeTo(x + width / 2, area.width / 2 + 100)
    closeTo(y + height / 2, area.height / 2 - 60)
    // What another app needs to show it, without the vault.
    const { dataURL = "", mimeType } = file.files[element!.fileId!] ?? {}
    expect(mimeType).toMatch(/^image\//)
    expect(dataURL.startsWith(`data:${mimeType};base64,`)).toBe(true)

    await page.keyboard.press("Control+z")
    await expect.poll(() => count(page), { message: name }).toBe(0)
  }
  await expect(panels(page)).toHaveCount(1)
})

test("a large picture is made to fit what is in view", async ({ page }) => {
  await start(page, { "Big.svg": svg("#f00", 8000, 4000) })
  await openDrawing(page)
  await drop(page, "Big.svg")
  await expect.poll(() => count(page)).toBe(1)
  const area = (await canvasOf(page).boundingBox())!
  const [{ width, height } = { width: 0, height: 0 }] = await elements(page)
  expect(width).toBeLessThanOrEqual(area.width / 2 + 1)
  expect(height).toBeLessThanOrEqual(area.height / 2 + 1)
  expect(width / height).toBeCloseTo(2)
})

test("other files become a text linked to them, and those of a folder don't overlap", async ({
  page,
}) => {
  await start(page, {
    "Ideas.md": "Some ideas\n",
    "Costs.xlsx": "not opened",
    "Paper.pdf": "not opened",
    "All/A rather long name for a note.md": "",
    "All/b.txt": "b",
    "All/c.svg": svg("#f00", 300, 200),
    "All/d.xlsx": "not opened",
    "All/e.svg": svg("#00f", 30, 200),
    "All/Deeper/f.md": "",
    "Work/Work.md": "",
    "Work/g.md": "",
  })
  await openDrawing(page)
  const texts = async () =>
    (await elements(page)).map(({ text, link }) => [text, link])
  for (const [path, text, link] of [
    ["Ideas.md", "Ideas", "[[Ideas]]"],
    ["Costs.xlsx", "Costs.xlsx", "[[Costs.xlsx]]"],
    ["Paper.pdf", "Paper.pdf", "[[Paper.pdf]]"],
    // A folder with a note is that note.
    ["Work", "Work", "[[Work]]"],
  ] as const) {
    await drop(page, path)
    await expect.poll(texts).toEqual([[text, link]])
    await page.keyboard.press("Control+z")
    await expect.poll(texts).toEqual([])
  }

  await drop(page, "All")
  await expect.poll(() => count(page)).toBe(5)
  const all = await elements(page)
  expect(
    all.map(({ text, customData }) => text ?? customData?.rocky?.file),
  ).toEqual([
    "A rather long name for a note",
    "b.txt",
    "/All/c.svg",
    "d.xlsx",
    "/All/e.svg",
  ])
  for (const [index, a] of all.entries())
    for (const b of all.slice(index + 1))
      expect(
        a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y,
      ).toBe(true)
  await page.keyboard.press("Control+z")
  await expect.poll(() => count(page)).toBe(0)
  await expect(panels(page)).toHaveCount(1)
})

test("a dropped note's text is followed to the note", async ({ page }) => {
  await start(page, { "Ideas.md": "Some ideas\n" })
  await openDrawing(page)
  await drop(page, "Ideas.md")
  await expect.poll(() => count(page)).toBe(1)
  const { x, y } = await at(page)
  await page.mouse.click(x, y)
  await frameOf(page)
    .locator(".excalidraw-hyperlinkContainer")
    .getByRole("link")
    .click()
  await expect(page.locator(".cm-content:visible")).toContainText("Some ideas")
})

test("Insert image from vault offers the images, and puts one in the middle", async ({
  page,
}) => {
  await start(page, {
    "Images/Rome.svg": svg("#f00", 40, 20),
    "Rome.md": "",
  })
  await openDrawing(page)
  const insert = async () => {
    await frameOf(page).getByTestId("main-menu-trigger").click()
    await frameOf(page)
      .getByText("Insert image from vault", { exact: true })
      .click()
  }
  const dialog = page.getByRole("dialog", { name: "Insert image from vault" })
  await insert()
  await expect(dialog.getByLabel("Filter files")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await insert()
  await expect(dialog.getByRole("button", { name: /Rome/ })).toHaveCount(1)
  await page.keyboard.type("rome")
  await page.keyboard.press("Enter")
  await expect.poll(() => count(page)).toBe(1)
  expect((await elements(page))[0]?.customData?.rocky?.file).toBe(
    "/Images/Rome.svg",
  )
  const area = (await canvasOf(page).boundingBox())!
  await expect.poll(() => colorIn(canvasOf(page), "red")).toBeGreaterThan(300)
  const { x, width } = await seen(canvasOf(page), "red")
  closeTo(x + width / 2, area.width / 2)
  await page.keyboard.press("Control+z")
  await expect.poll(() => count(page)).toBe(0)
})

test("a changed image is shown at once, without writing the drawing or a step to undo", async ({
  page,
}) => {
  await start(page, { "Rome.svg": svg("#f00", 400, 200) })
  await openDrawing(page)
  await drop(page, "Rome.svg")
  await expect.poll(() => count(page)).toBe(1)
  const middle = await at(page)
  await page.mouse.move(middle.x, middle.y)
  await page.mouse.down()
  await page.mouse.move(middle.x + 40, middle.y + 20, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => colorIn(canvasOf(page), "red")).toBeGreaterThan(1000)
  const before = await seen(canvasOf(page), "red")
  // Until the move is saved.
  await page.waitForTimeout(1000)
  const written = await readBrowserVault(page, PLAN)

  await seedBrowserVault(page, { "Rome.svg": svg("#00f", 800, 400) })
  await expect
    .poll(() => colorIn(canvasOf(page), "blue"), { timeout: 20_000 })
    .toBeGreaterThan(1000)
  const after = await seen(canvasOf(page), "blue")
  for (const side of ["x", "y", "width", "height"] as const)
    closeTo(after[side], before[side])
  await page.waitForTimeout(1000)
  expect(await readBrowserVault(page, PLAN)).toBe(written)

  // Undo takes back the move, not the picture, and saves the new one.
  await page.keyboard.press("Control+z")
  await expect
    .poll(async () => {
      const file = await read(page)
      return svgOf(copyOf(file, file.elements[0]))
    })
    .toContain("#00f")
  expect(await colorIn(canvasOf(page), "red")).toBe(0)
  // The next takes back the drop, and doing it again brings the new picture.
  await page.keyboard.press("Control+z")
  await expect.poll(() => count(page)).toBe(0)
  await page.keyboard.press("Control+Shift+z")
  await expect.poll(() => count(page)).toBe(1)
  await expect.poll(() => colorIn(canvasOf(page), "blue")).toBeGreaterThan(1000)
  expect(await colorIn(canvasOf(page), "red")).toBe(0)

  // One half written, or gone, leaves the drawing its own.
  await seedBrowserVault(page, { "Rome.svg": "<svg" })
  await page.waitForTimeout(3000)
  expect(await colorIn(canvasOf(page), "blue")).toBeGreaterThan(1000)
  await removeBrowserVault(page, "Rome.svg")
  await expect(row(page, "Rome.svg")).toHaveCount(0, { timeout: 20_000 })
  await reloadVault(page)
  await openDrawing(page)
  await expect.poll(() => colorIn(canvasOf(page), "blue")).toBeGreaterThan(1000)
})

test("a new picture keeps the crop, or is whole where its proportions are others", async ({
  page,
}) => {
  const crop = {
    x: 200,
    y: 0,
    width: 200,
    height: 200,
    naturalWidth: 400,
    naturalHeight: 200,
  }
  // Blue on the right half, which is what shows.
  const halves = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="400" height="400" fill="#f00"/><rect x="400" width="400" height="400" fill="#00f"/></svg>`
  await start(page, {
    "Rome.svg": halves,
    [PLAN]: withPicture("/Rome.svg", "#0f0", {
      width: 200,
      height: 200,
      crop,
    }),
  })
  const written = await readBrowserVault(page, PLAN)
  // Changed while the drawing was not open.
  await openDrawing(page)
  await expect.poll(() => colorIn(canvasOf(page), "blue")).toBeGreaterThan(5000)
  expect(await colorIn(canvasOf(page), "red")).toBe(0)
  const box = await seen(canvasOf(page), "blue")
  closeTo(box.width, box.height)
  await page.waitForTimeout(1000)
  expect(await readBrowserVault(page, PLAN)).toBe(written)

  await seedBrowserVault(page, { "Rome.svg": svg("#f00", 100, 400) })
  await expect
    .poll(() => colorIn(canvasOf(page), "red"), { timeout: 20_000 })
    .toBeGreaterThan(1000)
  const tall = await seen(canvasOf(page), "red")
  // As large as it was, in other proportions.
  closeTo(tall.height, box.height * 2)
  closeTo(tall.width, box.width / 2)
  closeTo(tall.x + tall.width / 2, box.x + box.width / 2)
})

test("renaming and moving the image keeps it connected, and it is a backlink", async ({
  page,
}) => {
  await start(page, {
    "Rome.svg": svg("#f00", 400, 200),
    "Images/Images.md": "",
  })
  await openDrawing(page)
  await drop(page, "Rome.svg")
  await expect.poll(() => count(page)).toBe(1)
  const fileNow = async () => (await elements(page))[0]?.customData?.rocky?.file

  await rowAction(page, "Rome.svg", "Rename…")
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type("Roma")
  await page.keyboard.press("Enter")
  const update = page.getByRole("button", { name: "Update links", exact: true })
  await update.click()
  await expect.poll(fileNow).toBe("/Roma.svg")
  await expect(row(page, "Roma.svg")).toBeVisible()
  await row(page, "Roma.svg").dragTo(row(page, "Images"))
  await update.click()
  await expect.poll(fileNow).toBe("/Images/Roma.svg")

  await expect(canvasOf(page)).toBeVisible()
  await expect.poll(() => colorIn(canvasOf(page), "red")).toBeGreaterThan(1000)
  await seedBrowserVault(page, { "Images/Roma.svg": svg("#00f", 400, 200) })
  await expect
    .poll(() => colorIn(canvasOf(page), "blue"), { timeout: 20_000 })
    .toBeGreaterThan(1000)
})

test("a drawing's own words get it no file that is not an image in the vault", async ({
  page,
}) => {
  await start(page, {
    "Secret.md": svg("#f00", 400, 200),
    [PLAN]: withPicture("/Secret.md", "#0f0"),
  })
  for (const file of ["/Secret.md", "/../Rome.svg", "/.rocky/Rome.svg"]) {
    await seedBrowserVault(page, {
      ".rocky/Rome.svg": svg("#f00", 400, 200),
      [PLAN]: withPicture(file, "#0f0"),
    })
    await reloadVault(page)
    await openDrawing(page)
    await expect
      .poll(() => colorIn(canvasOf(page), "lime"))
      .toBeGreaterThan(1000)
    await page.waitForTimeout(500)
    expect(await colorIn(canvasOf(page), "red"), file).toBe(0)
  }
})

test("an embedded drawing shows the image as it is now, and takes no drops", async ({
  page,
}) => {
  await start(page, {
    "Rome.svg": svg("#f00", 400, 200),
    "Other.svg": svg("#0f0", 400, 200),
    "Uses.md": "![[Plan.excalidraw]]\n\nEnd\n",
    [PLAN]: withPicture("/Rome.svg", "#0f0"),
  })
  const written = await readBrowserVault(page, PLAN)
  await openKept(page, "Uses")
  const picture = page.locator(".rocky-markdown-embed img:visible")
  await expect.poll(() => colorIn(picture, "red")).toBeGreaterThan(1000)
  await seedBrowserVault(page, { "Rome.svg": svg("#00f", 400, 200) })
  await expect
    .poll(() => colorIn(picture, "blue"), { timeout: 20_000 })
    .toBeGreaterThan(1000)
  await row(page, "Other.svg").dragTo(picture)
  await page.waitForTimeout(1000)
  expect(await readBrowserVault(page, PLAN)).toBe(written)
})

test("a drawing of Obsidian's, which is only shown, takes no drops", async ({
  page,
}) => {
  const scene = JSON.stringify({ type: "excalidraw", elements: [] })
  const text = `---\nexcalidraw-plugin: parsed\n---\n\n# Drawing\n\`\`\`json\n${scene}\n\`\`\`\n`
  await start(page, { "Old.md": text, "Rome.svg": svg("#f00", 400, 200) })
  await openKept(page, "Old")
  await expect(canvasOf(page)).toBeVisible()
  await drag(page, "Rome.svg", await at(page))
  await expect(page.locator("[data-file-drop-zone]")).toHaveCount(0)
  await page.mouse.up()
  // It opens there instead.
  await expect(page.getByRole("tab", { name: "Rome.svg" })).toBeFocused()
  await expect(panels(page)).toHaveCount(1)
  expect(await readBrowserVault(page, "Old.md")).toBe(text)
})

test("a file dragged to a drawing's edge opens beside it, and in its middle goes in it", async ({
  page,
}) => {
  await start(page, { "Ideas.md": "Some ideas\n", "Other.md": "Other\n" })
  await openKept(page, "Ideas")
  await openDrawing(page)
  const area = (await canvasOf(page).boundingBox())!
  const right = { x: area.x + area.width - 24, y: area.y + area.height / 2 }
  await drag(page, "Ideas.md", await at(page))
  await expect(dropLabel(page)).toHaveText("Insert link")
  await page.mouse.up()
  await expect(dropLabel(page)).toHaveCount(0)
  await expect.poll(() => count(page)).toBe(1)
  await expect(panels(page)).toHaveCount(1)

  await drag(page, "Other.md", right)
  await expect(dropLabel(page)).toHaveText("Open to the right")
  await page.mouse.up()
  await expect(panels(page)).toHaveCount(2)
  await expect(
    panels(page).nth(1).getByRole("tab", { name: "Other" }),
  ).toBeFocused()
  expect(await count(page)).toBe(1)
  await page.getByRole("button", { name: "Close Other" }).click()
  await expect(panels(page)).toHaveCount(1)

  await holdTab(page, page.getByRole("tab", { name: "Ideas" }), right)
  await expect(dropLabel(page)).toHaveText("Split right")
  await page.mouse.up()
  await expect(panels(page)).toHaveCount(2)
  expect(await count(page)).toBe(1)
})

test("a fast drag straight onto the drawing starts", async ({ page }) => {
  await start(page, { "Ideas.md": "Some ideas\n" })
  await openDrawing(page)
  const to = await at(page)
  await row(page, "Ideas.md").hover()
  await page.mouse.down()
  await drawn(page)
  // The first move is over the frame already.
  await page.mouse.move(to.x, to.y)
  await page.mouse.move(to.x + 4, to.y)
  await page.mouse.move(to.x + 8, to.y)
  await page.mouse.up()
  await expect.poll(() => count(page)).toBe(1)
})

test("a file with # in its path is refused with the reason", async ({
  page,
}) => {
  await start(page, {
    "Rome #1.svg": svg("#f00", 400, 200),
    "Ideas #1.md": "",
  })
  await openDrawing(page)
  for (const path of ["Rome #1.svg", "Ideas #1.md"]) {
    await drop(page, path)
    const toast = frameOf(page).locator(".Toast")
    await expect(toast).toContainText("with # in its name")
    await toast.getByRole("button").click()
  }
  expect(await count(page)).toBe(0)
})
