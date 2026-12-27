import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  openKept,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const BASE = {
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
const FORMULA = "a".repeat(40)
const IMAGE = "b".repeat(40)
const image = (id: string, fileId: string, place: object) => ({
  ...BASE,
  id,
  type: "image",
  fileId,
  status: "pending",
  scale: [1, 1],
  crop: null,
  ...place,
})

const ELEMENTS = [
  // The formula is in the middle, where a drawing that opens has its view.
  image("formula1", FORMULA, { x: 100, y: 80, width: 120, height: 60 }),
  image("picture1", IMAGE, { x: 0, y: 0, width: 40, height: 40 }),
  {
    ...BASE,
    id: "box00001",
    type: "rectangle",
    x: 260,
    y: 170,
    width: 60,
    height: 50,
    link: "[[Old name]]",
  },
  {
    ...BASE,
    id: "text0001",
    type: "text",
    x: 0,
    y: 190,
    width: 90,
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
  },
]

const obsidianNote = (elements: object[] = ELEMENTS, back = "") => `---
excalidraw-plugin: parsed
tags: [sketch]
budget: 40
---
==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠==

${back}
# Excalidraw Data

## Text Elements
milestone ^text0001

## Element Links
box00001: [[Harbour]]

## Embedded Files
${FORMULA}: $$x^2$$
${IMAGE}: [[red.svg]]

%%
## Drawing
\`\`\`json
${JSON.stringify({ type: "excalidraw", version: 2, elements, appState: { viewBackgroundColor: "#ffffff" } })}
\`\`\`
%%`

const RED = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ff0000"/></svg>`

async function start(page: Page, files: Record<string, string>) {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "code", "markdown", "excalidraw"],
    }),
    "red.svg": RED,
    "Harbour.md": "Ships\n",
    ...files,
  })
  await openBrowserVault(page)
}

const canvasOf = (page: Page) =>
  page
    .frameLocator('iframe[title="Drawing (Excalidraw)"]:visible')
    .locator("canvas.interactive")
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Convert to .excalidraw?" })

const askButton = (page: Page) =>
  page.getByRole("button", { name: "Convert to .excalidraw", exact: true })

async function askToConvert(page: Page, name: string) {
  await openKept(page, name)
  await askButton(page).click()
  await expect(dialog(page)).toBeVisible()
}
const convert = (page: Page) =>
  dialog(page).getByRole("button", { name: "Convert", exact: true })

/** The picture of the drawing in the open note, once it is there. */
async function embedded(page: Page) {
  const picture = page.locator(".rocky-markdown-embed img:visible")
  await expect(picture).toHaveCount(1)
  await expect(picture).toHaveJSProperty("complete", true)
  return picture.evaluate(async (node) => {
    const shown = node as HTMLImageElement
    const canvas = document.createElement("canvas")
    canvas.width = 640
    canvas.height = 440
    const context = canvas.getContext("2d")!
    context.drawImage(shown, 0, 0, 640, 440)
    return {
      width: Math.round(shown.getBoundingClientRect().width),
      pixels: [...context.getImageData(0, 0, 640, 440).data],
    }
  })
}

test("an Obsidian drawing becomes one to edit, with all that leads to it", async ({
  page,
}) => {
  const original = obsidianNote(undefined, "Written on the back.\n")
  await start(page, {
    "Trips/Plan.excalidraw.md": original,
    "Uses.md":
      "![[Plan.excalidraw|200]]\n\n[[Plan.excalidraw|the plan]] and [it](Trips/Plan.excalidraw.md)\n\n[[Plan.excalidraw#^frame=a1|a corner]]\n",
  })
  await openKept(page, "Uses")
  const before = await embedded(page)
  expect(before.width).toBe(200)

  await expandTree(page)
  await askToConvert(page, "Plan.excalidraw")
  const told = dialog(page)
  await expect(convert(page)).toBeEnabled()
  await expect(told).toContainText(
    "This makes Plan.excalidraw, which can be edited here, and moves Plan.excalidraw.md to the trash.",
  )
  await expect(told.getByRole("listitem").first()).toHaveText(
    "Uses: Trips/Plan.excalidraw.md → Plan.excalidraw",
  )
  await expect(told).toContainText("a part of the drawing")
  await expect(told.getByRole("listitem").last()).toHaveText(
    "Uses: Plan.excalidraw#^frame=a1",
  )
  await expect(
    told.getByLabel("Text that is not in the new drawing"),
  ).toHaveText("Written on the back.")
  // Nothing is done before the user agrees.
  await told.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await readBrowserVault(page, "Trips/Plan.excalidraw")).toBeNull()
  expect(await readBrowserVault(page, "Trips/Plan.excalidraw.md")).toBe(
    original,
  )

  await askButton(page).click()
  await convert(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "Plan" })).toHaveCount(1)
  await expect(canvasOf(page)).toBeVisible()

  expect(await readBrowserVault(page, "Trips/Plan.excalidraw.md")).toBeNull()
  expect(
    await readBrowserVault(page, ".rocky/trash/Trips/Plan.excalidraw.md"),
  ).toBe(original)
  const made = async () =>
    JSON.parse((await readBrowserVault(page, "Trips/Plan.excalidraw")) ?? "{}")
  const file = await made()
  expect(file.properties).toEqual({ tags: ["sketch"], budget: 40 })
  expect(file.elements).toMatchObject([
    {
      id: "formula1",
      customData: { rocky: { formula: { language: "latex", source: "x^2" } } },
    },
    { id: "picture1", customData: { rocky: { file: "/red.svg" } } },
    { id: "box00001", link: "[[Harbour]]" },
    { id: "text0001", text: "milestone" },
  ])

  // It is where the original was shown, and looks the same.
  const uses = (await readBrowserVault(page, "Uses.md")) ?? ""
  expect(uses).toMatch(/^!\[\[Plan(\.excalidraw)?\|200\]\]/)
  expect(uses).toMatch(/\[\[Plan(\.excalidraw)?\|the plan\]\]/)
  expect(uses).toContain("[it](Plan.excalidraw)")
  expect(uses).toMatch(/\[\[Plan(\.excalidraw)?#\^frame=a1\|a corner\]\]/)
  await page.getByRole("tab", { name: "Uses" }).click()
  const after = await embedded(page)
  expect(after.width).toBe(before.width)
  const off = after.pixels.filter(
    (value, at) => Math.abs(value - before.pixels[at]!) > 8,
  )
  expect(off.length).toBeLessThan(before.pixels.length / 1000)
  expect(before.pixels.some((value) => value !== before.pixels[0])).toBe(true)

  // The formula, in the middle, can be edited.
  await page.getByRole("tab", { name: "Plan" }).click()
  const box = (await canvasOf(page).boundingBox())!
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  const formula = page.getByRole("textbox", { name: "LaTeX" })
  await expect(formula).toHaveValue("x^2")
  await formula.fill("y^3")
  await page.keyboard.press("Control+Enter")
  await expect
    .poll(async () => (await made()).elements[0].customData.rocky.formula)
    .toEqual({ language: "latex", source: "y^3" })

  // The original comes back from the trash as it was.
  await page.getByRole("button", { name: "Trash", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Trash" })
    .getByRole("button", { name: /Restore/ })
    .click()
  await expect
    .poll(() => readBrowserVault(page, "Trips/Plan.excalidraw.md"))
    .toBe(original)
  expect((await made()).elements[0].customData.rocky.formula.source).toBe("y^3")
})

test("a plain .md drawing becomes a file of its name", async ({ page }) => {
  await start(page, { "Plan.md": obsidianNote() })
  await askToConvert(page, "Plan")
  await expect(convert(page)).toBeEnabled()
  // All the note says is in the drawing.
  await expect(
    dialog(page).getByLabel("Text that is not in the new drawing"),
  ).toHaveCount(0)
  await convert(page).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(canvasOf(page)).toBeVisible()
  expect(await readBrowserVault(page, "Plan.md")).toBeNull()
  expect(await readBrowserVault(page, "Plan.excalidraw")).toContain("x^2")
})

test("nothing is done when the name is taken or the drawing cannot be read", async ({
  page,
}) => {
  const files = {
    "Plan.md": obsidianNote(),
    "Plan.excalidraw": JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [],
    }),
    "Broken.md": "---\nexcalidraw-plugin: parsed\n---\n## Drawing\nnothing\n",
    "Uses.md": "[[Broken]]\n",
  }
  await start(page, files)
  for (const [path, why] of [
    ["Plan.md", /already exists/],
    ["Broken.md", /no drawing that Rocky can read/],
  ] as const) {
    await sidebar(page)
      .locator(`[title="${path}"]`)
      .click({ modifiers: ["ControlOrMeta"] })
    await askButton(page).click()
    await expect(dialog(page).getByRole("alert")).toHaveText(why)
    await expect(convert(page)).toBeDisabled()
    await dialog(page).getByRole("button", { name: "Cancel" }).click()
    await expect(dialog(page)).toHaveCount(0)
  }
  for (const [path, text] of Object.entries(files))
    expect(await readBrowserVault(page, path)).toBe(text)
  expect(await readBrowserVault(page, "Broken.excalidraw")).toBeNull()
})

test("what was just typed is in it, and a note that changes meanwhile is read again", async ({
  page,
}) => {
  await start(page, {
    "Plan.md": obsidianNote(),
    "Uses.md": "[[Plan#^group=b2]] and [[Plan]]\n",
  })
  await openKept(page, "Uses")
  await page.locator(".cm-content:visible").click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type("Typed in a note that links to it.")
  await openKept(page, "Plan")
  // The note before it has such a button too.
  await expect(askButton(page)).toBeVisible()
  await page.getByRole("button", { name: "Source" }).click()
  await page.locator(".cm-content:visible").focus()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Typed on the back.")
  await page.getByRole("button", { name: "Live preview" }).click()
  await askButton(page).click()
  const left = dialog(page).getByLabel("Text that is not in the new drawing")
  await expect(left).toHaveText("Typed on the back.")

  // Another program writes in the note while the user reads.
  const changed = obsidianNote(undefined, "From elsewhere.\n")
  await seedBrowserVault(page, { "Plan.md": changed })
  await convert(page).click()
  await expect(dialog(page).getByRole("alert")).toContainText(
    "changed meanwhile",
  )
  await expect(left).toHaveText("From elsewhere.")
  expect(await readBrowserVault(page, "Plan.md")).toBe(changed)
  expect(await readBrowserVault(page, "Plan.excalidraw")).toBeNull()

  await convert(page).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await readBrowserVault(page, ".rocky/trash/Plan.md")).toBe(changed)
  expect(await readBrowserVault(page, "Uses.md")).toContain(
    "Typed in a note that links to it.",
  )
})
