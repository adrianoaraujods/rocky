import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  openKept,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { splitWithTab } from "./tab-drag.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const settings = (...plugins: string[]) =>
  JSON.stringify({ enabledPlugins: ["image", "markdown", ...plugins] })

const SHAPE = {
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

const TEXT = {
  ...SHAPE,
  id: "t1",
  type: "text",
  x: 50,
  y: 50,
  width: 80,
  height: 25,
  text: "milestone",
  originalText: "milestone",
  fontSize: 20,
  fontFamily: 5,
  textAlign: "left",
  verticalAlign: "top",
  containerId: null,
  autoResize: true,
  lineHeight: 1.25,
}

const RED = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ff0000"/></svg>`
const IMAGE = {
  ...SHAPE,
  id: "i1",
  type: "image",
  x: 100,
  y: 75,
  width: 40,
  height: 40,
  fileId: "red",
  status: "saved",
  scale: [1, 1],
  crop: null,
}

const drawing = (elements: object[], extra: object = {}) =>
  JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    ...extra,
    elements,
    appState: { viewBackgroundColor: "#ffffff" },
    files: {
      red: {
        id: "red",
        mimeType: "image/svg+xml",
        dataURL: `data:image/svg+xml;base64,${btoa(RED)}`,
        created: 0,
      },
    },
  })

const filled = (color: string, extra: object = {}) =>
  drawing([{ ...SHAPE, strokeColor: color, backgroundColor: color }], extra)

async function open(page: Page, files: Record<string, string>) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": settings("excalidraw"),
    ...files,
  })
  await openBrowserVault(page)
  await openKept(page, "Uses")
}

const openNote = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true }).click()

const embeds = (page: Page) => page.locator(".rocky-markdown-embed")
const pictures = (page: Page) => embeds(page).locator("img:visible")

/** How many pixels of what the user sees there match each test. */
async function seen(place: Locator) {
  // The picture is made again as its file changes, so its place is what is shot.
  const clip = await place.boundingBox()
  // One that is replaced between being found and being measured has no box.
  // Nothing is seen then: an error would end the poll that looks again.
  if (!clip) return { dark: 0, light: 0, red: 0, blue: 0 }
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
    const found = { dark: 0, light: 0, red: 0, blue: 0 }
    for (let at = 0; at < pixels.length; at += 4) {
      const [r, g, b] = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!]
      if (r < 70 && g < 70 && b < 70) found.dark++
      if (r > 190 && g > 190 && b > 190) found.light++
      if (r > 200 && g < 60 && b < 60) found.red++
      if (r < 60 && g < 60 && b > 200) found.blue++
    }
    return found
  }, png)
}

const sizes = (page: Page) =>
  pictures(page).evaluateAll((all) =>
    all.map((one) => {
      const { width, height } = one.getBoundingClientRect()
      return [Math.round(width), Math.round(height)]
    }),
  )

test("a drawing shows where a note embeds it, by either name and at the size asked for", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" })
  const plan = drawing([SHAPE, TEXT, IMAGE], {
    properties: { up: "[[Uses]]" },
  })
  const uses =
    "Text\n\n![[Plan.excalidraw]]\n\n![[Plan]]\n\n![[Plan|50]]\n\n![[Plan.excalidraw|100x90]]\n\n![red|60](red.svg)\n\n![[red.svg|100x90]]\n\n![[red.svg|4000x2000]]\n"
  await open(page, { "Plan.excalidraw": plan, "red.svg": RED, "Uses.md": uses })
  await expect(pictures(page)).toHaveCount(7)
  await expect
    .poll(async () => (await sizes(page)).slice(0, 6))
    .toEqual([
      [136, 96],
      [136, 96],
      [50, 35],
      [100, 90],
      [60, 60],
      [100, 90],
    ])

  // One too wide for the note keeps its shape.
  const [width = 0, height = 0] = (await sizes(page))[6] ?? []
  expect(width).toBeGreaterThan(300)
  expect(Math.abs(width - 2 * height)).toBeLessThan(3)

  // Its picture is in it, and it suits the page.
  const first = pictures(page).first()
  await expect.poll(async () => (await seen(first)).red).toBeGreaterThan(1000)
  const light = await seen(first)
  expect(light.dark).toBeGreaterThan(300)
  expect(light.light).toBeGreaterThan(8000)
  // An image loads no font from outside: the drawing's is in it.
  const source = await first.evaluate(
    (img) =>
      new Promise<string>((resolve, reject) => {
        const request = new XMLHttpRequest()
        request.addEventListener("load", () => resolve(request.responseText))
        request.addEventListener("error", () => reject(new Error("no picture")))
        request.open("GET", (img as HTMLImageElement).src)
        request.send()
      }),
  )
  expect(source).toMatch(/@font-face[^}]*Excalifont[^}]*url\(["']?data:/)

  await page.getByRole("button", { name: "Switch to dark theme" }).click()
  await expect.poll(async () => (await seen(first)).dark).toBeGreaterThan(8000)
  expect((await seen(first)).light).toBeGreaterThan(300)

  await first.click()
  await expect(page.getByRole("tab", { name: "Plan.excalidraw" })).toBeVisible()
  expect(await readBrowserVault(page, "Uses.md")).toBe(uses)
  expect(await readBrowserVault(page, "Plan.excalidraw")).toBe(plan)
})

test("an embedded drawing follows its file, changed in Rocky or outside", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" })
  await open(page, {
    "Plan.excalidraw": filled("#ff0000"),
    "Uses.md": "![[Plan]]\n",
    "Other.md": "Other\n",
  })
  const first = pictures(page).first()
  await expect.poll(async () => (await seen(first)).red).toBeGreaterThan(5000)

  // Outside: the same shape in another colour.
  await seedBrowserVault(page, { "Plan.excalidraw": filled("#0000ff") })
  await expect
    .poll(async () => (await seen(first)).blue, { timeout: 20_000 })
    .toBeGreaterThan(5000)

  // In Rocky, beside the note: the picture grows with what is drawn.
  await openKept(page, "Other")
  await splitWithTab(page, "Other.md")
  await openNote(page, "Plan")
  const canvas = page
    .frameLocator('iframe[title="Drawing (Excalidraw)"]')
    .locator("canvas.interactive")
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the canvas has no box")
  const [x, y] = [box.x + box.width - 120, box.y + box.height - 120]
  await page.mouse.click(x, y)
  await page.keyboard.press("r")
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y + 40, { steps: 8 })
  await page.mouse.up()
  await expect
    .poll(async () => (await sizes(page))[0]?.[1] ?? 0)
    .toBeGreaterThan(150)
})

test("an embed says that a drawing is empty or cannot be read, and shows it once it can", async ({
  page,
}) => {
  await open(page, {
    "Empty.excalidraw": drawing([]),
    "New.excalidraw": "",
    "Erased.excalidraw": drawing([{ ...SHAPE, isDeleted: true }]),
    "Broken.excalidraw": '{"type":"excalidraw","elements":[',
    "Uses.md":
      "![[Empty]]\n\n![[New]]\n\n![[Erased]]\n\n![[Broken.excalidraw]]\n",
  })
  for (const at of [0, 1, 2])
    await expect(embeds(page).nth(at)).toContainText("This drawing is empty")
  const broken = embeds(page).nth(3)
  await expect(broken).toContainText("This drawing could not be shown")
  await expect(broken).toContainText("not an Excalidraw drawing")
  await expect(pictures(page)).toHaveCount(0)

  await seedBrowserVault(page, { "Broken.excalidraw": filled("#ff0000") })
  await expect(broken.locator("img:visible")).toHaveCount(1, {
    timeout: 20_000,
  })
  await expect(broken).not.toContainText("could not be shown")

  await embeds(page).first().getByRole("link").click()
  await expect(
    page.getByRole("tab", { name: "Empty.excalidraw" }),
  ).toBeVisible()
})

test("with the plugin off, an embedded drawing is a link", async ({ page }) => {
  await open(page, {
    ".rocky/settings.json": settings("code"),
    "Plan.excalidraw": filled("#ff0000"),
    "Uses.md": "![[Plan.excalidraw]]\n\n![[Plan]]\n",
  })
  const embed = embeds(page).first()
  await expect(embed).toHaveText("Plan.excalidraw")
  await expect(embed.getByRole("link")).toHaveAttribute(
    "data-link-state",
    "resolved",
  )
  await expect(page.locator("iframe")).toHaveCount(0)

  // Turned on, it is a picture, by its note name too.
  await page.getByRole("button", { name: "Workspace settings" }).click()
  const dialog = page.getByRole("dialog", { name: "Workspace settings" })
  await dialog.getByRole("tab", { name: "Plugins" }).click()
  await dialog.getByRole("switch", { name: /Drawing/ }).check()
  await page.keyboard.press("Escape")
  await expect(pictures(page)).toHaveCount(2)
})

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0

test("a note with many drawings is quick to scroll and type in", async ({
  page,
}) => {
  const names = Array.from({ length: 60 }, (_, i) => `D${i}`)
  await open(page, {
    ...Object.fromEntries(
      names.map((name, i) => [
        `${name}.excalidraw`,
        drawing(
          Array.from({ length: 80 }, (_, n) => ({
            ...(n % 2 ? SHAPE : TEXT),
            id: `e${n}`,
            x: (n % 10) * 90,
            y: Math.floor(n / 10) * 60 + i,
          })),
        ),
      ]),
    ),
    "Uses.md": `Start\n\n${names.map((name) => `![[${name}]]\n`).join("\n")}\nEnd\n`,
  })
  await expect(pictures(page).first()).toBeVisible()
  const editor = page.locator(".cm-content:visible").first()

  // Straight to the end: what was passed over does not hold up what is there.
  await editor.getByText("Start", { exact: true }).click()
  const last = page.locator('.rocky-markdown-embed img[alt="D59"]:visible')
  await expect(async () => {
    // Again, as the pictures that take their room push the end away.
    await page.keyboard.press("Control+End")
    await expect(last).toBeInViewport({ timeout: 500 })
  }).toPass({ timeout: 10_000 })

  await page.keyboard.press("Control+Home")
  await expect(
    page.locator('.rocky-markdown-embed img[alt="D0"]:visible'),
  ).toBeVisible()
  await expect(editor.getByText("Start", { exact: true })).toBeInViewport()
  // From the key to the next frame, once the first keys have warmed up.
  const times: number[] = []
  for (let i = 0; i < 12; i++)
    times.push(
      await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const start = performance.now()
            document.execCommand("insertText", false, "x")
            requestAnimationFrame(() =>
              setTimeout(() => resolve(performance.now() - start)),
            )
          }),
      ),
    )
  // Generous for a busy machine; it takes about a frame.
  expect(median(times)).toBeLessThan(100)
})
