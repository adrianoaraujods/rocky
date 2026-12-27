// Writing a sheet range without remembering it: "Copy embed" on selected cells,
// and the sheets listed after `#` in a Markdown note (#121).
import type { Page } from "@playwright/test"

import type { Sheet } from "../../../packages/spreadsheet-frame/src/workbook.ts"
import { writeXlsx } from "../../../packages/spreadsheet-frame/src/xlsx.ts"

import {
  expandTree,
  openBrowserVault,
  openKept,
  readBrowserVault,
  seedBrowserVault,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { ON, cellAt, frame } from "./spreadsheet.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

function sheet(name: string, rows: (string | null)[][], rest = {}): Sheet {
  const cells: Sheet["cells"] = {}
  rows.forEach((row, at) =>
    row.forEach((v, column) => {
      if (v !== null) (cells[at] ??= {})[column] = { v }
    }),
  )
  return { name, cells, columnWidths: {}, merges: [], ...rest }
}

const ROWS = [
  ["Item", "Cost", null, "note"],
  ["Tea", "4", null, null],
  [null, null, null, null],
  ["Milk", "2", null, null],
]

const xlsx = async (...sheets: Sheet[]) => [...(await writeXlsx({ sheets }))]

async function open(
  page: Page,
  files: Record<string, string | number[]>,
  settings: object = {},
) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": JSON.stringify({ ...JSON.parse(ON), ...settings }),
    ...files,
  })
  await openBrowserVault(page)
  if (Object.keys(files).some((path) => path.includes("/")))
    await expandTree(page)
}

/** Selects from one cell to another, by zero-based row and column. */
async function select(page: Page, from: [number, number], to = from) {
  const [start, end] = [await cellAt(page, ...from), await cellAt(page, ...to)]
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 5 })
  await page.mouse.up()
}

/** The cells that the spreadsheet says are selected. */
const selected = (page: Page) =>
  frame(page).locator("[data-u-comp=defined-name] input")

async function copyEmbed(page: Page, at: { x: number; y: number }) {
  await page.mouse.click(at.x, at.y, { button: "right" })
  await frame(page).getByText("Copy embed", { exact: true }).click()
  await expect(
    frame(page).getByText("Copy embed", { exact: true }),
  ).toBeHidden()
}

/** Pastes at the end of a note, after `keys`. */
async function pasteIn(page: Page, name: string, ...keys: string[]) {
  await openKept(page, name)
  // A press could land on an embed.
  await page.locator(".cm-content:visible").first().focus()
  await page.keyboard.press("ControlOrMeta+End")
  for (const key of keys) await page.keyboard.press(key)
  await page.keyboard.press("ControlOrMeta+v")
}

const embeds = (page: Page) => page.locator(".rocky-markdown-embed:visible")
/** What an embed shows, once the cursor is on the first line and not on it. */
async function shown(page: Page, embed = 0) {
  await page.keyboard.press("ControlOrMeta+Home")
  return texts(page, embed)
}
const texts = (page: Page, embed = 0) =>
  embeds(page)
    .nth(embed)
    .locator("tr")
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      ),
    )

test("Copy embed gives the cells selected, which a note shows once it is pasted", async ({
  page,
}) => {
  await open(page, {
    "Work/Costs.xlsx": await xlsx(sheet("My sheet's", ROWS)),
    "Uses.md": "Text\n\n",
  })
  await openKept(page, "Costs.xlsx")
  await select(page, [0, 0], [1, 1])
  await expect(selected(page)).toHaveValue("A1:B2")
  await copyEmbed(page, await cellAt(page, 1, 1))
  await pasteIn(page, "Uses")
  await expect
    .poll(() => readBrowserVault(page, "Uses.md"))
    .toBe("Text\n\n![[Costs.xlsx#'My sheet''s'!A1:B2]]")
  await expect
    .poll(() => shown(page))
    .toEqual([
      ["Item", "Cost"],
      ["Tea", "4"],
    ])
})

test("whole columns and rows give the part that has data", async ({ page }) => {
  await open(page, {
    "Costs.xlsx": await xlsx(sheet("Budget", ROWS)),
    "Uses.md": "\n",
  })
  await openKept(page, "Costs.xlsx")
  const corner = await cellAt(page, 0, 0)
  // The heads of the columns A and B.
  await page.mouse.click(corner.x, corner.y - 22)
  await page.keyboard.down("Shift")
  await page.mouse.click(corner.x + 88, corner.y - 22)
  await page.keyboard.up("Shift")
  await copyEmbed(page, { x: corner.x + 88, y: corner.y - 22 })
  await pasteIn(page, "Uses")
  await expect
    .poll(() => readBrowserVault(page, "Uses.md"))
    .toBe("\n![[Costs.xlsx#Budget!A1:B4]]")
  await expect
    .poll(() => shown(page))
    .toEqual([
      ["Item", "Cost"],
      ["Tea", "4"],
      ["", ""],
      ["Milk", "2"],
    ])

  await openKept(page, "Costs.xlsx")
  // The head of row 1.
  await cellAt(page, 0, 0)
  await page.mouse.click(corner.x - 66, corner.y)
  await copyEmbed(page, { x: corner.x - 66, y: corner.y })
  await pasteIn(page, "Uses", "Enter")
  await expect
    .poll(() => readBrowserVault(page, "Uses.md"))
    .toBe("\n![[Costs.xlsx#Budget!A1:B4]]\n![[Costs.xlsx#Budget!A1:D1]]")
})

test("Copy embed names the file as the vault's links do, and says when it cannot", async ({
  page,
}) => {
  await open(
    page,
    {
      "Work/Costs.xlsx": await xlsx(sheet("A|B", ROWS)),
      "Notes/Uses.md": "\n",
      "Work/Year #1.csv": "Tea,1\n",
    },
    { linkTarget: "relative" },
  )
  await openKept(page, "Costs.xlsx")
  await select(page, [0, 0], [0, 1])
  await expect(selected(page)).toHaveValue("A1:B1")
  await copyEmbed(page, await cellAt(page, 0, 0))
  await pasteIn(page, "Uses")
  // No wikilink can name this sheet.
  await expect
    .poll(() => readBrowserVault(page, "Notes/Uses.md"))
    .toBe("\n![](../Work/Costs.xlsx#'A%7CB'!A1:B1)")
  await expect.poll(() => shown(page)).toEqual([["Item", "Cost"]])

  await openKept(page, "Year #1.csv")
  await select(page, [0, 0])
  await copyEmbed(page, await cellAt(page, 0, 0))
  await expect(frame(page).getByRole("alert")).toContainText("# in its name")
})

test("a selection with a hidden column shows as it does in the spreadsheet", async ({
  page,
}) => {
  await open(page, {
    "Costs.xlsx": await xlsx(sheet("Budget", ROWS, { hiddenColumns: [1] })),
    "Uses.md": "\n",
  })
  await openKept(page, "Costs.xlsx")
  // The column beside A is C, as B is hidden.
  await select(page, [0, 0], [1, 1])
  await expect(selected(page)).toHaveValue("A1:C2")
  await copyEmbed(page, await cellAt(page, 0, 0))
  await pasteIn(page, "Uses")
  await expect
    .poll(() => shown(page))
    .toEqual([
      ["Item", ""],
      ["Tea", ""],
    ])
})

const list = (page: Page) => page.locator(".cm-tooltip-autocomplete")
const options = (page: Page) => list(page).getByRole("option")

test("# after a spreadsheet's name lists its sheets, and after a note's its headings", async ({
  page,
}) => {
  await open(page, {
    "Costs.xlsx": await xlsx(
      sheet("Year", ROWS),
      sheet("Budget", [["Rent"]]),
      sheet("My budget", [["Food"]]),
    ),
    "Ideas.md": "# Zebra\n\n## Apple\n",
    "Uses.md": "",
  })
  await openKept(page, "Uses")
  await page.locator(".cm-content:visible").first().click()
  await page.keyboard.type("![[Costs.xlsx#")
  await expect(options(page)).toHaveText(["Year", "Budget", "My budget"], {
    timeout: 30_000,
  })
  await page.keyboard.type("budg")
  await expect(options(page)).toHaveText(["Budget", "My budget"])
  await page.keyboard.press("ArrowDown")
  await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Enter")
  await expect(list(page)).toBeHidden()
  await page.keyboard.type("]]")
  await expect
    .poll(() => readBrowserVault(page, "Uses.md"))
    .toBe("![[Costs.xlsx#'My budget']]")
  await page.keyboard.press("Enter")
  await expect.poll(() => texts(page)).toEqual([["Food"]])

  await page.keyboard.type("- [[Ideas#")
  await expect(options(page)).toHaveText(["Zebra", "Apple"])
  await page.keyboard.type("app")
  await expect(options(page)).toHaveText(["Apple"])
  // The editor takes no key for the list in its first moments.
  await page.waitForTimeout(150)
  await page.keyboard.press("Enter")
  await page.keyboard.type("]]")
  await expect
    .poll(() => readBrowserVault(page, "Uses.md"))
    .toBe("![[Costs.xlsx#'My budget']]\n- [[Ideas#Apple]]")
})

test("the list of sheets works in the cell of a table", async ({ page }) => {
  await open(page, {
    "Costs.xlsx": await xlsx(sheet("Year", ROWS), sheet("Budget", [["Rent"]])),
    "Uses.md": "Top\n\n| a | b |\n| - | - |\n| x | y |\n",
  })
  await openKept(page, "Uses")
  await page.locator(".rocky-table td").first().click()
  await page.keyboard.type(" [[Costs.xlsx#")
  await expect(options(page)).toHaveText(["Year", "Budget"], {
    timeout: 30_000,
  })
  await page.waitForTimeout(150)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await page.keyboard.type("]]")
  await expect
    .poll(() => readBrowserVault(page, "Uses.md"))
    .toContain("| x [[Costs.xlsx#Budget]] | y |")
})
