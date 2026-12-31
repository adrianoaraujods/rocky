import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening a note loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "markdown"] })

async function openNote(
  page: Page,
  text: string,
  others: Record<string, string> = {},
): Promise<Locator> {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Home.md": text,
    ...others,
  })
  // The server's journeys open the drawer in the helper.
  if (
    !process.env.ROCKY_SERVER_E2E_VAULT &&
    (page.viewportSize()?.width ?? 0) < 768
  )
    await page
      .getByRole("button", { name: "Open sidebar", exact: true })
      .click()
  await openBrowserVault(page)
  await sidebar(page).getByRole("button", { name: "Home", exact: true }).click()
  await expect(
    page.locator("[data-code-editor] .cm-content").first(),
  ).toBeVisible()
  return page.locator("[data-code-editor]")
}

const saved = (page: Page) =>
  expect.poll(() => readBrowserVault(page, "Home.md"))

/** The text of every cell, row by row. */
const grid = (table: Locator) =>
  table
    .locator("tr")
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.children].map((cell) => (cell.textContent ?? "").trim()),
      ),
    )

function median(list: number[] = []) {
  return list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0
}

/** A table row of nine cells. */
function wideRow(cell: string) {
  return `|${` ${cell} |`.repeat(9)}`
}

const PLAIN = "Before\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter\n"

test("tables show in live preview with GitHub's whole syntax, and opening the note leaves the file as it is", async ({
  page,
}) => {
  const source = [
    "Text right above",
    "| Place | Nights | Cost | Notes |",
    "|:------|:------:|-----:|---|",
    "| [[Plan\\|My plan]] | 3 | 240 | **Old** and `a\\|b` |",
    "| [Plan](Plan.md) |  | $x^2$ | one<br>two \\| three |",
    "| [ref][r] | ~~gone~~ |",
    "",
    "[r]: https://example.com",
    "",
    "a | b",
    "--|--",
    "1 | 2",
    "",
    "> [!note] Callout",
    "> | q | r |",
    "> |---|---|",
    "> | 1 | 2 |",
    "",
    "- item",
    "  | x | y |",
    "  |---|---|",
    "  | 1 | 2 |",
    "",
    "```",
    "| not | a table |",
    "|---|---|",
    "```",
    "",
    "![[Embedded]]",
    "",
  ].join("\n")
  const editor = await openNote(page, source, {
    "Plan.md": "# Plan\n",
    "Embedded.md": "| e | f |\n|---|---|\n| 1 | 2 |\n",
  })
  const tables = editor.getByRole("table")
  await expect(tables).toHaveCount(5)
  // An embedded note is only read.
  const embedded = editor.locator(".rocky-embedded-note")
  await expect(embedded.getByRole("table")).toHaveCount(1)
  await expect(embedded.locator(".rocky-table button")).toHaveCount(0)
  expect(await grid(tables.nth(0))).toEqual([
    ["Place", "Nights", "Cost", "Notes"],
    ["My plan", "3", "240", "Old and a|b"],
    ["Plan", "", expect.stringContaining("x"), "onetwo | three"],
    ["ref", "gone", "", ""],
  ])
  const first = tables.nth(0)
  await expect(first.locator("td").nth(1)).toHaveCSS("text-align", "center")
  await expect(first.locator("td").nth(2)).toHaveCSS("text-align", "right")
  await expect(first.locator("strong")).toHaveText("Old")
  await expect(first.locator("code")).toHaveText("a|b")
  await expect(first.locator("del")).toHaveText("gone")
  await expect(first.locator(".katex")).toHaveCount(1)
  await expect(first.getByText("My plan")).toHaveAttribute(
    "data-link-state",
    "resolved",
  )
  await expect(first.getByRole("link", { name: "ref" })).toHaveAttribute(
    "href",
    "https://example.com",
  )
  expect(await grid(tables.nth(1))).toEqual([
    ["a", "b"],
    ["1", "2"],
  ])
  await expect(editor.locator('[data-callout="note"] table')).toHaveCount(1)
  await expect(editor.locator(".cm-content").first()).toContainText(
    "| not | a table |",
  )

  await first.getByText("My plan").click()
  await expect(page.getByRole("tab", { name: "Plan.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  expect(await readBrowserVault(page, "Home.md")).toBe(source)
})

test("cells are written in place, with the keys between them, and one undo history", async ({
  page,
}) => {
  const editor = await openNote(page, PLAIN)
  const table = editor.getByRole("table")
  await table.getByText("1", { exact: true }).click()
  await expect(page.getByRole("textbox", { name: "a, row 1" })).toBeFocused()
  await page.keyboard.press("End")
  await page.keyboard.type("0 | x")
  await saved(page).toContain("| 10 \\| x | 2 |")

  await page.keyboard.press("Tab")
  await expect(page.getByRole("textbox", { name: "b, row 1" })).toBeFocused()
  await page.keyboard.type("two")
  // Tab in the last cell adds a row.
  await page.keyboard.press("Tab")
  await expect(page.getByRole("textbox", { name: "a, row 2" })).toBeFocused()
  await page.keyboard.type("new")
  await saved(page).toBe(
    "Before\n\n| a | b |\n| --- | --- |\n| 10 \\| x | two |\n| new |  |\n\nAfter\n",
  )
  await page.keyboard.press("Shift+Tab")
  await expect(page.getByRole("textbox", { name: "b, row 1" })).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect(
    page.getByRole("textbox", { name: "Header of column 2" }),
  ).toBeFocused()
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("textbox", { name: "b, row 2" })).toBeFocused()

  // Undo goes back through the cells: the new text, the row, the cell before.
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+z")
  await expect(table.locator("tr")).toHaveCount(2)
  await page.keyboard.press("Control+z")
  await expect(table.locator("td").nth(1)).toHaveText("2")
  await page.keyboard.press("Control+z")
  await saved(page).toBe(PLAIN)
  for (let i = 0; i < 4; i++) await page.keyboard.press("Control+y")
  await saved(page).toContain("| 10 \\| x | two |\n| new |  |\n\nAfter")
})

test("arrows go in and out of a table, and text typed below it stays out of it", async ({
  page,
}) => {
  const editor = await openNote(page, PLAIN)
  await editor.getByText("Before").click()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect(
    page.getByRole("textbox", { name: "Header of column 1" }),
  ).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("textbox", { name: "a, row 1" })).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.type("Outside")
  await saved(page).toContain("| 1 | 2 |\n\nOutside\nAfter\n")
  await expect(editor.getByRole("table").locator("tr")).toHaveCount(2)

  // Backspace next to a table never joins a line to it.
  await page.keyboard.press("Home")
  await page.keyboard.press("Backspace")
  await page.keyboard.press("Backspace")
  await expect(page.getByRole("textbox", { name: "b, row 1" })).toBeFocused()
  await saved(page).toContain("| 1 | 2 |\n\nOutside")

  // Deleting the lines under it never pulls the next one in.
  await editor.getByText("Outside").click()
  await page.keyboard.press("Control+Shift+K")
  await page.keyboard.press("ArrowUp")
  await saved(page).toBe(PLAIN)
})

test("rows and columns are added, moved, aligned and deleted from their menus", async ({
  page,
}) => {
  const editor = await openNote(
    page,
    "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n",
  )
  const table = editor.getByRole("table")
  const item = (name: string) =>
    page
      .getByRole("menuitem", { name })
      .or(page.getByRole("menuitemradio", { name }))
  await table.getByText("1", { exact: true }).hover()
  await editor.getByRole("button", { name: "Options for column 1" }).click()
  await item("Align right").click()
  await saved(page).toContain("|--:|---|")
  await expect(table.locator("td").first()).toHaveCSS("text-align", "right")

  await editor.getByRole("button", { name: "Options for column 1" }).click()
  await item("Move column right").click()
  await saved(page).toBe("| b | a |\n|---|--:|\n| 2 | 1 |\n| 4 | 3 |\n")

  await table.getByText("4", { exact: true }).hover()
  await editor.getByRole("button", { name: "Options for row 2" }).click()
  await item("Move row up").click()
  await saved(page).toBe("| b | a |\n|---|--:|\n| 4 | 3 |\n| 2 | 1 |\n")

  await editor.getByRole("button", { name: "Add column" }).click()
  await page.keyboard.type("c")
  await saved(page).toContain("| b | a | c |\n|---|--:| --- |\n| 4 | 3 |  |")
  await editor.getByRole("button", { name: "Add row" }).click()
  await page.keyboard.type("5")
  await saved(page).toContain("| 2 | 1 |  |\n| 5 |  |  |\n")

  // The same, from the keyboard alone.
  await page.keyboard.press("Alt+ArrowUp")
  await saved(page).toContain("| 5 |  |  |\n| 2 | 1 |  |\n")
  await page.keyboard.press("Control+.")
  await item("Delete row").focus()
  await page.keyboard.press("Enter")
  await saved(page).toBe(
    "| b | a | c |\n|---|--:| --- |\n| 4 | 3 |  |\n| 2 | 1 |  |\n",
  )
  await expect(page.getByRole("textbox", { name: "b, row 2" })).toBeFocused()
  await page.keyboard.press("Control+.")
  await item("Delete column").click()
  await saved(page).toBe("| a | c |\n|--:| --- |\n| 3 |  |\n| 1 |  |\n")
  await page.keyboard.press("Control+.")
  await item("Delete table").click()
  await expect(table).toHaveCount(0)
  await page.keyboard.press("Control+z")
  await expect(table.locator("tr")).toHaveCount(3)
})

test("a handle dragged moves its row or column", async ({ page }) => {
  const editor = await openNote(
    page,
    "| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n",
  )
  const table = editor.getByRole("table")
  const drag = async (handle: Locator, onto: Locator) => {
    await handle.hover()
    await page.mouse.down()
    const box = await onto.boundingBox()
    if (!box) throw new Error("Nothing to drag onto")
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.8, {
      steps: 6,
    })
    await page.mouse.up()
  }
  await table.getByText("1", { exact: true }).hover()
  await drag(
    editor.getByRole("button", { name: "Options for column 1" }),
    table.getByText("3", { exact: true }).locator("xpath=ancestor-or-self::td"),
  )
  await saved(page).toContain("| b | c | a |")
  await table.getByText("2", { exact: true }).hover()
  await drag(
    editor.getByRole("button", { name: "Options for row 1" }),
    table.getByText("5", { exact: true }).locator("xpath=ancestor-or-self::td"),
  )
  await saved(page).toBe(
    "| b | c | a |\n|---|---|---|\n| 5 | 6 | 4 |\n| 2 | 3 | 1 |\n",
  )
  await expect(page.getByRole("menu")).toHaveCount(0)
})

async function insertTable(page: Page) {
  await page.keyboard.press("Control+p")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await palette.getByRole("textbox").fill("insert table")
  await palette.getByRole("button", { name: "Insert table" }).click()
}

test("a new table comes from the note's menu, the command palette and a typed header, ready to type in", async ({
  page,
}) => {
  const editor = await openNote(page, "---\ntags: [a]\n---\nStart\n")
  await editor.getByText("Start").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Insert", exact: true }).click()
  await page.getByRole("menuitem", { name: "Table" }).click()
  await expect(
    page.getByRole("textbox", { name: "Header of column 1" }),
  ).toBeFocused()
  await page.keyboard.type("Name")
  await page.keyboard.press("Tab")
  await page.keyboard.type("Age")
  await saved(page).toBe(
    "---\ntags: [a]\n---\nStart\n\n| Name | Age |\n| --- | --- |\n|  |  |\n",
  )
  // Enter on an empty last row leaves the table.
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await page.keyboard.type("| x | y |")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("textbox", { name: "x, row 1" })).toBeFocused()
  await page.keyboard.type("1")
  await saved(page).toContain("| x | y |\n| --- | --- |\n| 1 |  |")

  await page.keyboard.press("Escape")
  await insertTable(page)
  await expect(
    page.getByRole("textbox", { name: "Header of column 1" }),
  ).toBeFocused()
  await page.keyboard.type("Third")
  await saved(page).toContain("| Third |  |\n| --- | --- |\n|  |  |")
})

test("tables keep clear of the hidden frontmatter", async ({ page }) => {
  const editor = await openNote(
    page,
    "---\ntitle: T\n---\n| a |\n|---|\n| 1 |\n",
    { "Bare.md": "---\ntitle: B\n---" },
  )
  await editor.getByRole("table").getByText("a", { exact: true }).click()
  await page.keyboard.press("ArrowUp")
  await page.keyboard.type("Above")
  await saved(page).toBe("---\ntitle: T\n---\nAbove\n| a |\n|---|\n| 1 |\n")

  await sidebar(page).getByRole("button", { name: "Bare", exact: true }).click()
  await expect(page.getByRole("tab", { name: "Bare" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await insertTable(page)
  await expect(
    page.getByRole("textbox", { name: "Header of column 1" }),
  ).toBeFocused()
  await page.keyboard.type("x")
  await expect
    .poll(() => readBrowserVault(page, "Bare.md"))
    .toMatch(
      /^---\ntitle: B\n---\n+\| x \| {2}\|\n\| --- \| --- \|\n\| {2}\| {2}\|$/,
    )
})

test("Ctrl+K in a cell links to a note, with the pipe of its alias escaped", async ({
  page,
}) => {
  const editor = await openNote(page, PLAIN, { "Plan.md": "Text\n" })
  await editor.getByRole("table").getByText("1", { exact: true }).dblclick()
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Control+k")
  await page
    .getByRole("dialog", { name: "Link to a file" })
    .getByRole("button", { name: /Plan/ })
    .click()
  await saved(page).toContain("| [[Plan\\|1]] | 2 |")
  await page.keyboard.press("Tab")
  await expect(editor.getByRole("table").getByText("1")).toHaveAttribute(
    "data-link-state",
    "resolved",
  )
})

test("a table with Windows line breaks and missing cells keeps the rest of its source", async ({
  page,
}) => {
  const editor = await openNote(
    page,
    "a | b | c\r\n--|:-:|--\r\n1 | 2 | 3\r\n4\r\n\r\nEnd\r\n",
  )
  const cells = editor.getByRole("table").locator("td")
  await cells.nth(1).click()
  await page.keyboard.press("End")
  await page.keyboard.type("2")
  await cells.nth(4).click()
  await page.keyboard.type("five")
  await saved(page).toBe(
    "a | b | c\r\n--|:-:|--\r\n1 | 22 | 3\r\n| 4 | five |\r\n\r\nEnd\r\n",
  )

  await page.keyboard.press("Control+.")
  await page.getByRole("menuitem", { name: "Delete table" }).click()
  await saved(page).toBe("\r\n\r\nEnd\r\n")
})

test("a long table is quick to open, type in and add to", async ({ page }) => {
  const rows = Array.from(
    { length: 200 },
    (_, i) => `| [[Plan\\|Plan ${i}]] | **b${i}** | text ${i} | 4 | 5 | 6 |`,
  )
  const editor = await openNote(
    page,
    `| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n${rows.join("\n")}\n`,
    { "Plan.md": "Text\n" },
  )
  const table = editor.getByRole("table")
  await expect(table.locator("tr")).toHaveCount(201)
  await table.getByText("text 3", { exact: true }).click()
  // From the key to the next frame painted, once the first keys have warmed up.
  const time = (key: string) =>
    page.evaluate(
      (pressed) =>
        new Promise<number>((resolve) => {
          const target = document.activeElement
          if (!target) throw new Error("Nothing is focused")
          const start = performance.now()
          if (pressed === "Tab")
            target.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Tab",
                code: "Tab",
                keyCode: 9,
                bubbles: true,
                cancelable: true,
              }),
            )
          else document.execCommand("insertText", false, pressed)
          requestAnimationFrame(() => {
            const channel = new MessageChannel()
            channel.port1.addEventListener("message", () =>
              resolve(performance.now() - start),
            )
            channel.port1.start()
            channel.port2.postMessage(null)
          })
        }),
      key,
    )
  const times: Record<string, number[]> = { x: [], Tab: [] }
  for (let i = 0; i < 8; i++) {
    times.x?.push(await time("x"))
    times.Tab?.push(await time("Tab"))
  }
  // Generous for a busy machine; both take about a frame.
  expect(median(times.x)).toBeLessThan(100)
  expect(median(times.Tab)).toBeLessThan(100)
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("a wide table scrolls in its own box, and a tapped cell shows the controls", async ({
    page,
  }) => {
    const editor = await openNote(
      page,
      `${wideRow("Heading")}\n${wideRow("---")}\n${wideRow("text")}\n`,
    )
    const sizes = await editor
      .locator(".rocky-table-scroll")
      .evaluate((box) => {
        const pageBox = box.closest("[data-note-column]")?.parentElement
        return {
          scrolls: box.scrollWidth > box.clientWidth,
          pageScrolls:
            (pageBox?.scrollWidth ?? 0) > (pageBox?.clientWidth ?? 0),
        }
      })
    expect(sizes).toEqual({ scrolls: true, pageScrolls: false })
    const options = editor.getByRole("button", { name: "Options for column 2" })
    await expect(options).toHaveCount(0)
    await editor.getByRole("table").locator("td").nth(1).tap()
    await options.tap()
    await page.getByRole("menuitemradio", { name: "Align centre" }).tap()
    await saved(page).toContain("| --- | :-: | --- |")
  })
})
