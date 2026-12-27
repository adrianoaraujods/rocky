// Spreadsheets embedded in Markdown notes, and links to a sheet range (#120).
import type { Page } from "@playwright/test"

import type {
  Cell,
  Sheet,
} from "../../../packages/spreadsheet-frame/src/workbook.ts"
import { writeXlsx } from "../../../packages/spreadsheet-frame/src/xlsx.ts"

import {
  openBrowserVault,
  openKept,
  readBrowserVault,
  readBrowserVaultBytes,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { ON, frame, pressCell } from "./spreadsheet.ts"
import { splitWithTab } from "./tab-drag.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

type Value = Cell | string | number | null

function sheet(name: string, rows: Value[][], rest: Partial<Sheet> = {}) {
  const cells: Sheet["cells"] = {}
  rows.forEach((row, at) =>
    row.forEach((value, column) => {
      if (value === null) return
      ;(cells[at] ??= {})[column] =
        typeof value === "object" ? value : { v: value }
    }),
  )
  return { name, cells, columnWidths: {}, merges: [], ...rest }
}

const xlsx = async (...sheets: Sheet[]) => [...(await writeXlsx({ sheets }))]

async function open(page: Page, files: Record<string, string | number[]>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, ...files })
  await openBrowserVault(page)
  await openKept(page, "Uses")
}

const embeds = (page: Page) => page.locator(".rocky-markdown-embed")
const cells = (page: Page, embed = 0) => embeds(page).nth(embed).locator("td")

/** What the cells of an embed say, by row. */
const texts = (page: Page, embed = 0) =>
  embeds(page)
    .nth(embed)
    .locator("tr")
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      ),
    )

/** The cells selected in the spreadsheet that is open. */
const selection = (page: Page) =>
  frame(page).locator("[data-u-comp=defined-name] input")

const COSTS = () =>
  xlsx(
    sheet(
      "First",
      [
        [
          { v: "Item", s: { bold: true } },
          { v: "Cost", s: { italic: true, align: "center" } },
          "hidden",
        ],
        ["Tea", { v: 1234.5, s: { numberFormat: '"$"#,##0.00' } }],
        [],
        [
          { v: "<b>All</b>", s: { color: "#ffffff" } },
          { v: 7, f: "=3+4", s: { color: "#101010", fill: "#000080" } },
        ],
        [{ s: { fill: "#ff0000" } }],
      ],
      { hiddenColumns: [2] },
    ),
    sheet(
      "A#1!B2",
      [
        ["a", "b", "c"],
        ["d", "e", "f"],
        ["g", "h", "i"],
        ["merged", null, "j"],
        [null, null, "k"],
      ],
      { merges: [{ startRow: 3, endRow: 4, startColumn: 0, endColumn: 1 }] },
    ),
    sheet("Blank", []),
  )

test("a spreadsheet, a sheet or a range shows as a table, and one page reads them all", async ({
  page,
}) => {
  const costs = await COSTS()
  const uses =
    "Text\n\n![[Costs.xlsx]]\n\n![[Costs.xlsx#'A#1!B2'!B2:C3]]\n\n![[Costs.xlsx#A1:A2]]\n\n![[List.csv]]\n\n![](Costs.xlsx#'A%231!B2')\n"
  await open(page, {
    "Costs.xlsx": costs,
    "List.csv": "Note,Cost\n[[Ideas]],1.25\n",
    "Uses.md": uses,
  })
  await expect(embeds(page).locator("table")).toHaveCount(5)
  await expect(page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(1)
  expect(await texts(page)).toEqual([
    ["Item", "Cost"],
    ["Tea", "$1,234.50"],
    ["", ""],
    ["<b>All</b>", "7"],
  ])
  expect(await texts(page, 1)).toEqual([
    ["e", "f"],
    ["h", "i"],
  ])
  expect(await texts(page, 2)).toEqual([["Item"], ["Tea"]])
  expect(await texts(page, 3)).toEqual([
    ["Note", "Cost"],
    ["Ideas", "1.25"],
  ])
  expect((await texts(page, 4)).slice(3)).toEqual([["merged", "j"], ["k"]])
  const merged = embeds(page).nth(4).getByText("merged")
  await expect(merged).toHaveAttribute("rowspan", "2")
  await expect(merged).toHaveAttribute("colspan", "2")

  await expect(cells(page).nth(0)).toHaveCSS("font-weight", "600")
  await expect(cells(page).nth(1)).toHaveCSS("font-style", "italic")
  await expect(cells(page).nth(1)).toHaveCSS("text-align", "center")
  await expect(cells(page).nth(3)).toHaveCSS("text-align", "right")
  await expect(cells(page).nth(7)).toHaveCSS(
    "background-color",
    "rgb(0, 0, 128)",
  )
  await expect(embeds(page).nth(1).getByRole("link")).toHaveText(
    "Costs.xlsx › A#1!B2 › B2:C3",
  )

  expect(await readBrowserVault(page, "Uses.md")).toBe(uses)
  expect([
    ...((await readBrowserVaultBytes(page, "Costs.xlsx")) ?? []),
  ]).toEqual(costs)
})

/** The contrast between the text of a cell and what is behind it. */
const contrast = (page: Page, cell: number) =>
  cells(page)
    .nth(cell)
    .evaluate((element) => {
      const canvas = document.createElement("canvas")
      const context = canvas.getContext("2d")!
      const light = (...colors: string[]) => {
        for (const color of colors) {
          context.fillStyle = color
          context.fillRect(0, 0, 1, 1)
        }
        const [r = 0, g = 0, b = 0] = [
          ...context.getImageData(0, 0, 1, 1).data,
        ].map((part) => {
          const share = part / 255
          return share <= 0.04045
            ? share / 12.92
            : ((share + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const grounds: string[] = []
      for (let at: Element | null = element; at; at = at.parentElement)
        grounds.unshift(getComputedStyle(at).backgroundColor)
      const [one, two] = [
        light(...grounds),
        light(...grounds, getComputedStyle(element).color),
      ].toSorted((a, b) => b - a) as [number, number]
      return (one + 0.05) / (two + 0.05)
    })

test("text can be read in both themes, whatever its colours in the file", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" })
  await open(page, {
    "Costs.xlsx": await COSTS(),
    "Uses.md": "![[Costs.xlsx]]\n",
  })
  await expect(cells(page)).toHaveCount(8)
  for (const cell of [0, 6, 7])
    expect(await contrast(page, cell)).toBeGreaterThan(4.4)
  await page.getByRole("button", { name: "Switch to dark theme" }).click()
  await expect(page.locator("html")).toHaveClass(/dark/)
  for (const cell of [0, 6, 7])
    expect(await contrast(page, cell)).toBeGreaterThan(4.4)
})

test("an embed says what is missing or empty, and follows the file", async ({
  page,
}) => {
  await open(page, {
    "Costs.xlsx": await COSTS(),
    "Broken.xlsx": "not a workbook",
    "Uses.md":
      "![[Costs.xlsx#Budget]]\n\n![[Costs.xlsx#First!Total]]\n\n![[Costs.xlsx#Blank]]\n\n![[Gone.xlsx]]\n\n![[Broken.xlsx]]\n",
  })
  for (const [at, says] of [
    "There is no sheet “Budget” in Costs.xlsx",
    "There is no range “Total” in Costs.xlsx",
    "The sheet “Blank” is empty",
    "There is no file “Gone.xlsx”",
    "This spreadsheet could not be shown: The file is not an .xlsx workbook.",
  ].entries())
    await expect(embeds(page).nth(at)).toContainText(says)
  await expect(embeds(page).locator("table")).toHaveCount(0)

  // Changed by another program.
  await seedBrowserVault(page, {
    "Costs.xlsx": await xlsx(sheet("Budget", [["Rent"]])),
    "Gone.xlsx": await xlsx(sheet("S", [["here"]])),
  })
  await expect(cells(page, 0)).toHaveText(["Rent"], { timeout: 20_000 })
  await expect(cells(page, 3)).toHaveText(["here"])
})

test("an embed follows an edit in Rocky, and its bar and links open the range", async ({
  page,
}) => {
  await open(page, {
    "Costs.xlsx": await COSTS(),
    "Uses.md":
      "![[Costs.xlsx#A1:A2]]\n\n[[Costs.xlsx#'A#1!B2'!B2:C3|range]]\n\n[[Costs.xlsx#Budget|gone]]\n",
    "Other.md": "Other\n",
  })
  await expect(cells(page)).toHaveText(["Item", "Tea"])
  await openKept(page, "Other")
  await splitWithTab(page, "Other.md")
  const links = page.locator(".cm-content:visible").first()

  // Opened by the link, and then shown another place while it is open.
  await links.getByRole("link", { name: "'A#1!B2'!B2:C3" }).click()
  await expect(selection(page)).toHaveValue("B2:C3")
  await embeds(page).getByRole("link").click()
  await expect(selection(page)).toHaveValue("A1:A2")
  await links.getByRole("link", { name: "#Budget" }).click()
  await expect(frame(page).getByRole("alert")).toContainText(
    "“Budget” is not in this workbook",
  )
})

test("an edit in the spreadsheet shows in the note beside it", async ({
  page,
}) => {
  await open(page, {
    "List.csv": "Tea,1\n",
    "Uses.md": "![[List.csv]]\n",
    "Other.md": "Other\n",
  })
  await expect(cells(page)).toHaveText(["Tea", "1"])
  await openKept(page, "Other")
  await splitWithTab(page, "Other.md")
  await openKept(page, "List.csv")
  await pressCell(page, 1, 0)
  await page.keyboard.type("Milk")
  await page.keyboard.press("Enter")
  await expect(cells(page)).toHaveText(["Tea", "1", "Milk", ""])
})

test("with the plugin off, an embedded spreadsheet is a link", async ({
  page,
}) => {
  await open(page, {
    ".rocky/settings.json": JSON.stringify({
      enabledPlugins: ["image", "markdown"],
    }),
    "List.csv": "Tea,1\n",
    "Uses.md": "![[List.csv]]\n\n![[Gone.csv]]\n",
  })
  await expect(embeds(page)).toHaveText(["List.csv", "Gone.csv"])
  await expect(embeds(page).first().getByRole("link")).toHaveAttribute(
    "data-link-state",
    "resolved",
  )
  await expect(page.locator("iframe")).toHaveCount(0)

  await page.getByRole("button", { name: "Workspace settings" }).click()
  const dialog = page.getByRole("dialog", { name: "Workspace settings" })
  await dialog.getByRole("tab", { name: "Plugins" }).click()
  await dialog.getByRole("switch", { name: /Spreadsheet/ }).check()
  await page.keyboard.press("Escape")
  await expect(cells(page)).toHaveText(["Tea", "1"])
})

test("renaming a spreadsheet updates its embeds and keeps their ranges", async ({
  page,
}) => {
  await open(page, {
    "Costs.xlsx": await COSTS(),
    "Uses.md": "![[Costs.xlsx#'A#1!B2'!B2:C3]]\n",
  })
  await expect(cells(page)).toHaveCount(4)
  const tree = sidebar(page)
  await tree.getByRole("button", { name: "Rename Costs.xlsx" }).click()
  const field = page.getByLabel("New name for Costs.xlsx")
  await expect(field).toHaveValue("Costs")
  await field.fill("Spent")
  await field.press("Enter")
  await page
    .getByRole("dialog", { name: "Update links?" })
    .getByRole("button", { name: "Update links", exact: true })
    .click()
  await expect
    .poll(() => readBrowserVault(page, "Uses.md"))
    .toBe("![[Spent.xlsx#'A#1!B2'!B2:C3]]\n")
  await expect(embeds(page).getByRole("link")).toHaveText(
    "Spent.xlsx › A#1!B2 › B2:C3",
  )
  await expect(cells(page)).toHaveCount(4)
})

test("a large embed scrolls in its own box, keeps few rows, and says what it leaves out", async ({
  page,
}) => {
  // Text of more than a line, so that rows are not as tall as one is guessed.
  const rows = Array.from({ length: 5200 }, (_, row) =>
    Array.from({ length: 20 }, (_cell, column) =>
      column === 1 && row % 3 === 0 ? "word ".repeat(20) : `r${row}c${column}`,
    ),
  )
  await open(page, {
    "Large.xlsx": await xlsx(
      sheet("S", rows, {
        merges: [
          // Taller than what is kept.
          { startRow: 100, endRow: 899, startColumn: 2, endColumn: 3 },
        ],
      }),
    ),
    "Uses.md": "Start\n\n![[Large.xlsx]]\n\nEnd\n",
  })
  const box = embeds(page).getByRole("region")
  await expect(box).toBeVisible()
  await expect(embeds(page)).toContainText("First 5,000 of 5,200 rows")
  const size = await box.evaluate((element) => ({
    height: element.clientHeight,
    scrolls: element.scrollWidth > element.clientWidth,
    page: document.documentElement.scrollWidth <= innerWidth,
    note:
      element.closest(".cm-scroller")!.scrollWidth <=
      element.closest(".cm-scroller")!.clientWidth,
  }))
  expect(size).toMatchObject({ scrolls: true, page: true, note: true })
  expect(size.height).toBeLessThan(400)

  // Every key typed in the note costs time for each cell that is there.
  const few = async () => expect(await cells(page).count()).toBeLessThan(2500)
  await few()
  const scrollTo = (share: number) =>
    box.evaluate((element, to) => {
      element.scrollTo(0, element.scrollHeight * to)
    }, share)
  /** The first cells of the rows that show, and whether they fill the box. */
  const showing = () =>
    box.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect()
      const all = [...element.querySelectorAll("tr")]
        .map((row) => ({ row, at: row.getBoundingClientRect() }))
        .filter(({ at }) => at.bottom > top + 1 && at.top < bottom - 1)
      return {
        rows: all.map(({ row }) =>
          Number(row.cells[0]?.textContent?.match(/\d+/)?.[0]),
        ),
        full:
          (all[0]?.at.top ?? Infinity) <= top + 1 &&
          (all.at(-1)?.at.bottom ?? 0) >= bottom - 2,
      }
    })
  for (const share of [0.1, 0.5, 0.3, 0.02]) {
    await scrollTo(share)
    await expect.poll(async () => (await showing()).full).toBe(true)
    const { rows: seen } = await showing()
    expect(seen).toEqual(seen.map((_, at) => (seen[0] ?? 0) + at))
    expect(seen[0]).toBeGreaterThan(5000 * share * 0.5)
    // A merged cell keeps the columns after it in place.
    const columns = await box
      .getByText(`r${seen[1]}c4`, { exact: true })
      .evaluate((cell) => cell.getBoundingClientRect().left)
    const first = await box
      .locator("td", { hasText: new RegExp(`^r${seen[1]}c0$`) })
      .evaluate((cell) => cell.getBoundingClientRect().left)
    expect(columns - first).toBeGreaterThan(300)
    await few()
  }

  // Rows that turn out taller than guessed do not keep the end away.
  await box.press("End")
  await expect(box.getByText("r4999c0", { exact: true })).toBeInViewport()
  await few()

  const editor = page.locator(".cm-content:visible").first()
  await editor.getByText("Start", { exact: true }).click()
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
  expect(times.toSorted((a, b) => a - b)[6]).toBeLessThan(100)
})

/** A workbook whose cells say where they are. */
const placesBook = (length: number, columns: number) =>
  xlsx(
    sheet(
      "S",
      Array.from({ length }, (_, row) =>
        Array.from({ length: columns }, (_cell, at) => `r${row}c${at}`),
      ),
    ),
  )

test("an embed that was scrolled shows its rows after its file changed", async ({
  page,
}) => {
  await open(page, {
    "Rows.xlsx": await placesBook(500, 80),
    "Uses.md": "![[Rows.xlsx]]\n",
  })
  const box = embeds(page).getByRole("region")
  await expect(box).toBeVisible()
  await box.evaluate((element) => element.scrollTo(0, 9000))
  await expect(box.getByText("r250c0", { exact: true })).toBeInViewport()

  await seedBrowserVault(page, { "Rows.xlsx": await placesBook(501, 80) })
  await expect(box.locator("table")).toHaveAttribute("aria-rowcount", "501", {
    timeout: 20_000,
  })
  await expect(box.getByText("r250c0", { exact: true })).toBeInViewport()

  await seedBrowserVault(page, { "Rows.xlsx": await placesBook(8, 80) })
  await expect(box.locator("table")).toHaveAttribute("aria-rowcount", "8", {
    timeout: 20_000,
  })
  await expect(box.getByText("r0c0", { exact: true })).toBeInViewport()
  await expect(box.locator("tr")).toHaveCount(8)
})

test("the first Ctrl+End in a note of embeds stays at the end as they load", async ({
  page,
}) => {
  const rows = Array.from({ length: 60 }, (_, row) => [`r${row}`, row])
  const parts = Array.from(
    { length: 25 },
    (_, at) => `Part ${at}\n\n![[Rows.xlsx#A${at + 1}:B${at + 8}]]\n\n`,
  )
  await open(page, {
    "Rows.xlsx": await xlsx(sheet("S", rows)),
    "Uses.md": `Start\n\n${parts.join("")}The end\n`,
  })
  await expect(cells(page).first()).toBeVisible()
  const editor = page.locator(".cm-content:visible").first()
  await editor.getByText("Start", { exact: true }).click()
  await page.keyboard.press("Control+End")
  // The last embed, right above the end, has loaded.
  await expect(embeds(page).getByText("r31", { exact: true })).toBeVisible()
  await expect(editor.getByText("The end", { exact: true })).toBeInViewport()
})
