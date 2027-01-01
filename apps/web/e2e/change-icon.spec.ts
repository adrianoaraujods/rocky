import type { Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  rowAction,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Change icon in a file's menu. The first compile loads the engine's WASM and fonts.
test.setTimeout(120_000)

const HOME =
  "/*---\n# Mine\ntitle: 'Home'\nicon: \"map\" # old\ntags: [a,  b]\n---*/\n= Home\r\n"

const DRAWING = `${JSON.stringify(
  {
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    properties: { icon: "map", status: "draft" },
    elements: [],
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  },
  null,
  2,
)}\n`

async function start(page: Page) {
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
    "Home.typ": HOME,
    "Plan.md": "The plan\n",
    "Bad.md": "---\nicon: [\n---\nText\n",
    "Sketch.excalidraw": DRAWING,
    "Photo.png": [0x89, 0x50],
    "Paper.pdf": "%PDF-1.4\n",
    "main.rs": "fn main() {}\n",
    "Sales.csv": "a,b\n",
  })
  await openBrowserVault(page)
}

const row = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { name, exact: true })
const dialogFor = (page: Page, name: string) =>
  page.getByRole("dialog", { name: `Change the icon of ${name}` })
const text = (page: Page) => page.locator(".cm-content")

test("only the icon changes in the file, and the dialog starts at the one there is", async ({
  page,
}) => {
  await start(page)
  await rowAction(page, "Home", "Change icon")
  const dialog = dialogFor(page, "Home")
  const current = dialog.getByRole("option", { name: "map", exact: true })
  await expect(current).toBeInViewport()
  await expect(current).toHaveAttribute("aria-selected", "true")
  const search = dialog.getByRole("searchbox")
  await expect(search).toBeFocused()
  // A keyword of `activity`.
  await page.keyboard.type("seismic")
  await dialog.getByRole("option", { name: "activity", exact: true }).click()
  expect(await readBrowserVault(page, "Home.typ")).toBe(HOME)
  await dialog.getByRole("button", { name: "Confirm" }).click()

  await expect(row(page, "Home").locator(".lucide-activity")).toBeVisible()
  await expect(row(page, "Home")).toBeFocused()
  expect(await readBrowserVault(page, "Home.typ")).toBe(
    HOME.replace('"map"', "activity"),
  )
})

test("the grid draws the rows in view, and follows the arrow keys", async ({
  page,
}) => {
  await start(page)
  await rowAction(page, "Plan", "Change icon")
  const dialog = dialogFor(page, "Plan")
  const options = dialog.getByRole("option")
  await expect(options.first()).toBeVisible()
  expect(await options.count()).toBeLessThan(120)
  await expect(dialog.getByRole("button", { name: "Confirm" })).toBeDisabled()

  await page.keyboard.press("ArrowDown")
  const grid = dialog.getByRole("listbox")
  await expect(grid).toBeFocused()
  await page.keyboard.press("End")
  const active = async () =>
    page.locator(`[id="${await grid.getAttribute("aria-activedescendant")}"]`)
  await expect(await active()).toBeInViewport({ ratio: 1 })
  const [set, place] = await Promise.all(
    ["aria-setsize", "aria-posinset"].map(async (name) =>
      (await active()).getAttribute(name),
    ),
  )
  expect(place).toBe(set)
  const before = await (await active()).boundingBox()
  await page.keyboard.press("ArrowUp")
  const above = await (await active()).boundingBox()
  expect(above?.x).toBe(before?.x)
  expect(above?.y).toBeLessThan(before?.y ?? 0)
  await page.keyboard.press("Enter")
  await expect(await active()).toHaveAttribute("aria-selected", "true")

  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(row(page, "Plan")).toBeFocused()
  expect(await readBrowserVault(page, "Plan.md")).toBe("The plan\n")
})

for (const { name, tab, path, header } of [
  {
    name: "Plan",
    tab: "Plan.md",
    path: "Plan.md",
    header: "---\nicon: anchor\n---\n",
  },
  {
    name: "Bare",
    tab: "Bare",
    path: "Bare.typ",
    header: "/*---\nicon: anchor\n---*/\n",
  },
])
  test(`${path}: an open note gets a header, and keeps what is being typed`, async ({
    page,
  }) => {
    await page.goto("/")
    await seedBrowserVault(page, { "Bare.typ": "The plan\n" })
    await start(page)
    await row(page, name).click()
    await expect(
      page.getByRole("tab", { name: tab, exact: true }),
    ).toBeVisible()
    await text(page).click()
    await page.keyboard.press("Control+Home")
    await page.keyboard.type("Typed. ")
    await page.keyboard.press("Control+p")
    await page.keyboard.type("Change the open file's icon")
    await page.keyboard.press("Enter")
    await expect(dialogFor(page, name).getByRole("searchbox")).toBeFocused()
    await page.keyboard.type("anchor")
    await page.keyboard.press("Enter")
    await page.keyboard.press("Enter")

    await expect(row(page, name).locator(".lucide-anchor")).toBeVisible()
    await expect
      .poll(() => readBrowserVault(page, path))
      .toBe(`${header}Typed. The plan\n`)
    await expect(
      page
        .getByRole("region", { name: "Properties" })
        .getByRole("combobox", { name: "icon" }),
    ).toHaveValue("anchor")
    await expect(text(page)).toBeFocused()
    await page.keyboard.type("More. ")
    await expect
      .poll(() => readBrowserVault(page, path))
      .toBe(`${header}Typed. More. The plan\n`)
  })

test("an open drawing takes the icon and stays as it is", async ({ page }) => {
  await start(page)
  await row(page, "Sketch").click()
  const frame = page.frameLocator('iframe[title="Drawing (Excalidraw)"]')
  const canvas = frame.locator("canvas.interactive")
  await expect(canvas).toBeVisible()
  await canvas.evaluate((element) => element.setAttribute("data-same", ""))
  await rowAction(page, "Sketch", "Change icon")
  await expect(dialogFor(page, "Sketch").getByRole("searchbox")).toBeFocused()
  await page.keyboard.type("anchor")
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await expect(row(page, "Sketch").locator(".lucide-anchor")).toBeVisible()
  expect(await readBrowserVault(page, "Sketch.excalidraw")).toBe(
    DRAWING.replace("map", "anchor"),
  )
  await expect(frame.locator("canvas[data-same]")).toBeVisible()
})

test("a file without properties says why its icon can't be changed", async ({
  page,
}) => {
  await start(page)
  for (const name of ["Photo.png", "Paper.pdf", "main.rs", "Sales.csv"]) {
    await row(page, name).click({ button: "right" })
    const item = page.getByRole("menuitem", { name: "Change icon" })
    await expect(item).toBeDisabled()
    await item.hover()
    await expect(page.getByRole("tooltip")).toHaveText(
      "The icon of this type of file can't be changed",
    )
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
  }
})

test("properties that cannot be read are left alone, and Rocky says so", async ({
  page,
}) => {
  await start(page)
  await rowAction(page, "Bad", "Change icon")
  await expect(dialogFor(page, "Bad").getByRole("searchbox")).toBeFocused()
  await page.keyboard.type("anchor")
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await expect(
    page.getByText(/The icon of Bad\.md could not be changed: its properties/),
  ).toBeVisible()
  expect(await readBrowserVault(page, "Bad.md")).toBe(
    "---\nicon: [\n---\nText\n",
  )
})
