// Links in the cells of spreadsheets, made with the app's link picker (#122).
import type { Page } from "@playwright/test"

import { unzip } from "../../../packages/spreadsheet-frame/src/zip-fixture.ts"

import {
  openBrowserVault,
  readBrowserVault,
  readBrowserVaultBytes,
  reloadVault,
  seedBrowserVault,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import {
  ON,
  cellAt,
  file,
  frame,
  pressCell,
  sheetXml,
  xlsxWith,
} from "./spreadsheet.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const picker = (page: Page) =>
  page.getByRole("dialog", { name: "Link to a file" })

/** Opens a vault with `files`, and the workbook `name` in it. */
async function openWorkbook(
  page: Page,
  name: string,
  files: Record<string, string | number[]>,
) {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    ...files,
  })
  await openBrowserVault(page)
  await file(page, name).click()
  await cellAt(page, 0, 0)
}

/** Closes the link picker with nothing picked. */
async function cancel(page: Page) {
  await expect(picker(page).getByLabel("Filter files")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(picker(page)).toBeHidden()
  await inSheet(page)
}

/** Waits until the sheet has the keyboard. */
const inSheet = (page: Page) =>
  expect(page.locator('iframe[title="Spreadsheet (Univer)"]')).toBeFocused()

/** Picks a file in the link picker, and in it a heading or the whole note. */
async function pick(page: Page, name: string, heading?: string) {
  await picker(page).getByLabel("Filter files").fill(name)
  await picker(page)
    .getByRole("button", { name: new RegExp(name) })
    .first()
    .click()
  if (heading === undefined) return
  await page
    .getByRole("dialog", { name: `Link to a heading in ${name}` })
    .getByRole("button", { name: heading })
    .click()
}

/** What the hyperlinks of a workbook's first sheet lead to, by cell. */
async function hyperlinks(page: Page, path: string) {
  const bytes = await readBrowserVaultBytes(page, path)
  if (!bytes || bytes.length === 0) return {}
  const files = await unzip(bytes)
  const rels = files["xl/worksheets/_rels/sheet1.xml.rels"] ?? ""
  const targets = new Map(
    [...rels.matchAll(/<Relationship\s[^>]*>/g)].map(([tag]) => [
      attribute(tag, "Id"),
      attribute(tag, "Target"),
    ]),
  )
  const xml = files["xl/worksheets/sheet1.xml"] ?? ""
  return Object.fromEntries(
    [...xml.matchAll(/<hyperlink\s[^>]*>/g)].map(([tag]) => {
      const location = attribute(tag, "location")
      return [
        attribute(tag, "ref"),
        (targets.get(attribute(tag, "r:id")) ?? "") +
          (location === undefined ? "" : `#${location}`),
      ]
    }),
  )
}

/** The cells of a workbook's first sheet whose own style is underlined. */
async function underlined(page: Page, path: string) {
  const bytes = await readBrowserVaultBytes(page, path)
  if (!bytes) throw new Error(`there is no ${path}`)
  const files = await unzip(bytes)
  const styles = files["xl/styles.xml"] ?? ""
  const within = (tag: string) =>
    new RegExp(`<${tag}[ >].*?</${tag}>`, "s").exec(styles)?.[0] ?? ""
  const fonts = [
    ...within("fonts").matchAll(/<font\/>|<font>.*?<\/font>/gs),
  ].map(([font]) => /<u[ />]/.test(font))
  const formats = [...within("cellXfs").matchAll(/<xf[ />][^>]*>/g)].map(
    ([format]) => fonts[Number(attribute(format, "fontId") ?? 0)] ?? false,
  )
  return [...(files["xl/worksheets/sheet1.xml"] ?? "").matchAll(/<c [^>]*>/g)]
    .filter(([cell]) => formats[Number(attribute(cell, "s") ?? 0)])
    .map(([cell]) => attribute(cell, "r"))
}

test("[[ in an empty cell links it to the note that is picked, under the note's name", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": "",
    "Notes/Big ideas.typ": "Some ideas",
  })

  await pressCell(page, 1, 1)
  await page.keyboard.type("[[")
  await pick(page, "Big ideas")

  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ B2: "Notes/Big%20ideas.typ" })
  // The keyboard is back in the sheet.
  await page.keyboard.press("ArrowDown")
  await page.keyboard.type("next")
  await page.keyboard.press("Enter")
  await expect.poll(() => sheetXml(page, "Plan.xlsx")).toMatch(/<c r="B3"/)
})

/** Presses the start of a cell's text: what a link opens with. */
async function pressText(
  page: Page,
  row: number,
  column: number,
  modifiers: "Control"[] = [],
) {
  const at = await cellAt(page, row, column)
  for (const key of modifiers) await page.keyboard.down(key)
  await page.mouse.click(at.x - 36, at.y + 3)
  for (const key of modifiers) await page.keyboard.up(key)
}

/** The pixels in the middle of a cell, as rows of red, green, blue, opacity. */
async function pixelsIn(page: Page, row: number, column: number) {
  const { x, y } = await cellAt(page, row, column)
  const canvas = frame(page).locator("[id^=univer-sheet-main-canvas]")
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the sheet has no canvas")
  return canvas.evaluate(
    (element, [left, top, shown]) => {
      const sheet = element as HTMLCanvasElement
      const scale = sheet.width / shown
      const { data, width, height } = sheet
        .getContext("2d")!
        .getImageData(left * scale, top * scale, 80 * scale, 20 * scale)
      const pixel = (line: number, at: number) =>
        Array.from(data.subarray((line * width + at) * 4).subarray(0, 4))
      return Array.from({ length: height }, (_line, line) =>
        Array.from({ length: width }, (_pixel, at) => pixel(line, at)),
      )
    },
    [x - box.x - 40, y - box.y - 9, box.width] as const,
  )
}

const hex = (value: number) => value.toString(16).padStart(2, "0")

/** The colours in the middle of a cell. */
async function colorsIn(page: Page, row: number, column: number) {
  const pixels = (await pixelsIn(page, row, column)).flat()
  return [
    ...new Set(
      pixels.map((pixel) => `#${pixel.slice(0, 3).map(hex).join("")}`),
    ),
  ]
}

/** The line under a text without descenders: its lowest row of pixels tells. */
async function lineUnder(page: Page, row: number, column: number) {
  const rows = (await pixelsIn(page, row, column)).map((pixels) =>
    pixels.map(([, , , opacity = 0]) => opacity > 100),
  )
  const columns = rows.flatMap((drawn) =>
    drawn.flatMap((isInk, at) => (isInk ? [at] : [])),
  )
  const width = Math.max(...columns) - Math.min(...columns) + 1
  const lowest = rows.findLast((drawn) => drawn.includes(true)) ?? []
  const dashes = lowest
    .map((isInk) => (isInk ? "-" : " "))
    .join("")
    .trim()
  if (/^-+$/.test(dashes) && dashes.length >= width - 2) return "solid"
  return /^-{2,4}( {2,4}-{2,4}){4,} {0,4}-*$/.test(dashes) ? "dashed" : "none"
}

/** Waits until the workbook shows, with a link in the cell. */
async function isDrawn(page: Page, row = 0, column = 0) {
  // Opening the editor takes longer than drawing in it.
  await cellAt(page, row, column)
  await expect
    .poll(async () => (await colorsIn(page, row, column)).length)
    .toBeGreaterThan(1)
}

const tab = (page: Page, name: string) =>
  page.getByRole("tab", { name, exact: true })

const row = (number: number, ...cells: string[]) =>
  `<row r="${number}">${cells.join("")}</row>`
const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
const text = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`

test("Ctrl+K links the text of a cell, changes the link, and the link can be removed", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${row(1, text("A1", "Tea"))}</sheetData>`,
    ),
    "Ideas.typ": "= Tea time\n",
    "Work.typ": "Work",
  })

  await pressCell(page, 0, 0)
  await page.keyboard.press("Control+k")
  await pick(page, "Ideas", "Tea time")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ#Tea time" })

  await page.keyboard.press("Control+k")
  await pick(page, "Work")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Work.typ" })

  await page.keyboard.press("Control+z")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ#Tea time" })

  const { x, y } = await cellAt(page, 0, 0)
  await page.mouse.click(x, y, { button: "right" })
  await frame(page).getByText("Remove link").click()
  await expect.poll(() => hyperlinks(page, "Plan.xlsx")).toEqual({})
  await page.keyboard.press("Control+k")
  await expect(picker(page)).toBeVisible()
})

test("cancelling the picker leaves the cell as it was, with the keyboard in it", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.csv", {
    "Plan.csv": "Milk,2\nTea,3\n",
    "Ideas.typ": "Some ideas",
  })

  await pressCell(page, 0, 0)
  await page.keyboard.press("Control+k")
  await cancel(page)

  await page.keyboard.press("ArrowDown")
  await page.keyboard.type("[[")
  await cancel(page)

  await page.keyboard.press("ArrowRight")
  await page.keyboard.type("44")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Plan.csv"))
    .toBe("Milk,2\nTea,44\n")
})

test("[[ after other text keeps that text", async ({ page }) => {
  await openWorkbook(page, "Plan.csv", {
    "Plan.csv": "Milk,2\n",
    "Ideas.typ": "Some ideas",
  })

  await pressCell(page, 0, 0)
  await page.keyboard.type("Bread [[")
  await cancel(page)
  await expect
    .poll(() => readBrowserVault(page, "Plan.csv"))
    .toMatch(/^Bread,2\n$/)

  await page.keyboard.press("ArrowRight")
  await page.keyboard.type("See [[")
  await pick(page, "Ideas")
  await expect
    .poll(() => readBrowserVault(page, "Plan.csv"))
    .toMatch(/^Bread,\[\[Ideas\|See\]\]\n$/)
})

test("clearing a cell removes its link, and undo brings it back", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${row(1, text("A1", "Tea"))}</sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>`,
      false,
      "",
      ["Ideas.typ"],
    ),
    "Ideas.typ": "Some ideas",
  })

  await pressCell(page, 0, 0)
  await page.keyboard.press("Delete")
  await expect.poll(() => hyperlinks(page, "Plan.xlsx")).toEqual({})
  await page.keyboard.press("Control+z")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ" })

  // Emptied as text, it does not come back with what is typed next.
  await page.keyboard.press("F2")
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Backspace")
  await page.keyboard.press("Enter")
  await expect.poll(() => hyperlinks(page, "Plan.xlsx")).toEqual({})
  await pressCell(page, 0, 0)
  await page.keyboard.type("Plain")
  await page.keyboard.press("Enter")
  await expect.poll(() => sheetXml(page, "Plan.xlsx")).toMatch(/<c r="A1"/)
  expect(await hyperlinks(page, "Plan.xlsx")).toEqual({})
})

test("a copied cell takes its link along, and so does a moved one", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${row(1, text("A1", "Tea"), text("B1", "Plain"))}</sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>`,
      false,
      "",
      ["Ideas.typ"],
    ),
    "Ideas.typ": "Some ideas",
  })

  await pressCell(page, 0, 0)
  await page.keyboard.press("Control+c")
  await pressCell(page, 2, 0)
  await page.keyboard.press("Control+v")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ", A3: "Ideas.typ" })

  // A cell without a link, pasted over one with a link, is all of it.
  await pressCell(page, 0, 1)
  await page.keyboard.press("Control+c")
  await pressCell(page, 2, 0)
  await page.keyboard.press("Control+v")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ" })
  await page.keyboard.press("Control+z")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ", A3: "Ideas.typ" })

  await pressCell(page, 0, 0)
  await page.keyboard.press("Control+x")
  await pressCell(page, 4, 2)
  await page.keyboard.press("Control+v")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ C5: "Ideas.typ", A3: "Ideas.typ" })
})

test("a link in a .csv file is its text, and is still one after the file is opened again", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.csv", {
    "Plan.csv": "Milk,2\nTea,3\n",
    "Ideas.typ": "Some ideas",
  })

  await pressCell(page, 1, 1)
  await page.keyboard.type("[[")
  await pick(page, "Ideas")
  await expect
    .poll(() => readBrowserVault(page, "Plan.csv"))
    .toBe("Milk,2\nTea,[[Ideas]]\n")

  await reloadVault(page)
  await file(page, "Plan.csv").click()
  await isDrawn(page, 1, 1)
  await pressText(page, 1, 1)
  await expect(tab(page, "Ideas")).toBeVisible()
})

test("links of a workbook made elsewhere are followed as those in notes", async ({
  page,
}) => {
  await page
    .context()
    .route("https://example.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Web</title>" }),
    )
  const refs = ["A1", "A2", "A3", "A4", "A5"]
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${refs.map((ref, index) => row(index + 1, text(ref, "Follow me"))).join("")}</sheetData><hyperlinks>${[1, 2, 3, 4].map((id) => `<hyperlink ref="A${id}" r:id="rId${id}"${id === 2 ? ' location="Second"' : ""}/>`).join("")}<hyperlink ref="A5" location="S!C9"/></hyperlinks>`,
      false,
      "",
      [
        "Notes/Big%20ideas.typ",
        "Notes/Big%20ideas.typ",
        "list.txt",
        "https://example.com/page",
      ],
    ),
    "Notes/Big ideas.typ": `= First\n${"text\n\n".repeat(80)}= Second\n`,
    "list.txt": "one\n",
  })

  // Beside its text, the cell is selected as any other.
  const { right, y } = await cellAt(page, 0, 0)
  await page.mouse.click(right - 5, y)
  await expect(tab(page, "Big ideas")).toHaveCount(0)

  const popup = page.waitForEvent("popup")
  await pressText(page, 3, 0)
  const web = await popup
  await expect(web).toHaveURL("https://example.com/page")
  await web.close()

  // To another place of the workbook: what is typed goes there.
  await pressText(page, 4, 0)
  await page.keyboard.type("here")
  await page.keyboard.press("Enter")
  await expect.poll(() => sheetXml(page, "Plan.xlsx")).toMatch(/<c r="C9"/)

  // In a new tab of the same panel, with the workbook still open.
  await frame(page).getByRole("button", { name: "Dismiss" }).click()
  await isDrawn(page)
  await pressText(page, 0, 0, ["Control"])
  await expect(tab(page, "Big ideas")).toBeVisible()
  await expect(page.getByRole("region", { name: /^Panel \d+$/ })).toHaveCount(1)
  await tab(page, "Plan.xlsx").click()
  await isDrawn(page)
  await pressText(page, 2, 0, ["Control"])
  await expect(tab(page, "list.txt")).toBeVisible()
})

test("a link to a heading opens the note there", async ({ page }) => {
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${row(1, text("A1", "Tea"))}</sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1" location="Second"/></hyperlinks>`,
      false,
      "",
      ["Ideas.md"],
    ),
    "Ideas.md": `# First\n\n${"text\n\n".repeat(80)}# Second\n`,
  })
  await isDrawn(page)
  await pressText(page, 0, 0)
  await expect(tab(page, "Ideas.md")).toBeVisible()
  await expect(
    page.getByRole("textbox").getByText("Second", { exact: true }),
  ).toBeInViewport()
})

test("links have the app's colours, and one whose file is missing is marked", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.csv", {
    "Plan.csv": "[[Ideas]],[[Nowhere]],plain\n",
    "Ideas.typ": "Some ideas",
  })
  const [primary, destructive] = await page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d")!
    const style = getComputedStyle(document.body)
    return ["--primary", "--destructive"].map((token) => {
      canvas.fillStyle = style.getPropertyValue(token)
      canvas.fillRect(0, 0, 1, 1)
      const { data } = canvas.getImageData(0, 0, 1, 1)
      const channels = Array.from(data, (value) =>
        value.toString(16).padStart(2, "0"),
      )
      return `#${channels.slice(0, 3).join("")}`
    })
  })
  await expect.poll(() => colorsIn(page, 0, 0)).toContain(primary)
  await expect.poll(() => colorsIn(page, 0, 1)).toContain(destructive)
  expect(await colorsIn(page, 0, 0)).not.toContain(destructive)
  expect(await colorsIn(page, 0, 2)).toEqual(["#000000"])

  // The page hears of what happens to the files.
  await file(page, "Ideas").hover()
  await page.getByRole("button", { name: "Delete Ideas" }).click()
  await expect.poll(() => colorsIn(page, 0, 0)).toContain(destructive)
})

test("a link is underlined under the pointer only, and dashed when its file is missing", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.csv", {
    "Plan.csv": "[[Ideas]],[[Nowhere]],plain\n",
    "Ideas.typ": "Some ideas",
  })
  await isDrawn(page)
  await expect.poll(() => lineUnder(page, 0, 1)).toBe("dashed")
  expect(await lineUnder(page, 0, 0)).toBe("none")

  const { x, y } = await cellAt(page, 0, 0)
  // On the text, which starts at the left of the cell.
  await page.mouse.move(x - 25, y, { steps: 3 })
  await expect.poll(() => lineUnder(page, 0, 0)).toBe("solid")
  const plain = await cellAt(page, 0, 2)
  await page.mouse.move(plain.x, plain.y, { steps: 3 })
  await expect.poll(() => lineUnder(page, 0, 0)).toBe("none")

  await page.mouse.move(x - 25, y, { steps: 3 })
  await expect.poll(() => lineUnder(page, 0, 0)).toBe("solid")
  await file(page, "Ideas").hover()
  await expect.poll(() => lineUnder(page, 0, 0)).toBe("none")
})

const link = (ref: string, id: string) =>
  `<hyperlink ref="${ref}" r:id="${id}"/>`

test("the underline a workbook gives a link stays, and ours stays out of the file", async ({
  page,
}) => {
  const underlinedText = (ref: string) =>
    text(ref, "Tea").replace("<c ", '<c s="4" ')
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${row(1, underlinedText("A1"), text("B1", "Tea"), underlinedText("C1"))}</sheetData><hyperlinks>${link("A1", "rId1")}${link("B1", "rId1")}${link("C1", "rId2")}</hyperlinks>`,
      false,
      "",
      ["Ideas.typ", "Nowhere.typ"],
    ),
    "Ideas.typ": "Some ideas",
  })
  await isDrawn(page)
  expect(await lineUnder(page, 0, 0)).toBe("solid")
  expect(await lineUnder(page, 0, 1)).toBe("none")
  expect(await lineUnder(page, 0, 2)).toBe("solid")

  // Saved with the pointer on the link, and after its own text is edited.
  await pressCell(page, 0, 1)
  await page.keyboard.press("F2")
  await page.keyboard.type("room")
  const { x, y } = await cellAt(page, 0, 1)
  await page.keyboard.press("Enter")
  await page.mouse.move(x - 30, y, { steps: 3 })
  await expect.poll(() => lineUnder(page, 0, 1)).toBe("solid")
  await page.keyboard.type("more")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => sheetXml(page, "Plan.xlsx"))
    .toMatch(/<c r="B2"[^>]*><v>/)
  expect(await underlined(page, "Plan.xlsx")).toEqual(["A1", "C1"])
})

test("editing the text of a linked cell keeps the link, and how it looks out of the file", async ({
  page,
}) => {
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${row(1, text("A1", "Tea"))}</sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>`,
      false,
      "",
      ["Nowhere.typ"],
    ),
  })
  await isDrawn(page)
  await pressCell(page, 0, 0)
  await page.keyboard.press("F2")
  await page.keyboard.type("pot")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => sheetXml(page, "Plan.xlsx"))
    .toMatch(/<c r="A1" t="s"><v>/)
  expect(await hyperlinks(page, "Plan.xlsx")).toEqual({ A1: "Nowhere.typ" })
})

test("the text of a link in a .csv file is edited as the file has it", async ({
  page,
}) => {
  await openWorkbook(page, "List.csv", { "List.csv": "[[Ideas]],2\n" })
  await isDrawn(page)
  await pressCell(page, 0, 0)
  await page.keyboard.press("F2")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.type("|Tea")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "List.csv"))
    .toBe("[[Ideas|Tea]],2\n")
})

test("[[ over a formula replaces it, and Ctrl+K keeps it", async ({ page }) => {
  await openWorkbook(page, "Plan.xlsx", {
    "Plan.xlsx": xlsxWith(
      `<sheetData>${row(1, '<c r="A1"><f>1+1</f><v>2</v></c>', '<c r="B1"><f>1+2</f><v>3</v></c>')}</sheetData>`,
    ),
    "Ideas.typ": "Some ideas",
  })
  await pressCell(page, 0, 0)
  await page.keyboard.type("[[")
  await pick(page, "Ideas")
  await inSheet(page)
  await pressCell(page, 0, 1)
  await page.keyboard.press("Control+k")
  await pick(page, "Ideas")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ", B1: "Ideas.typ" })
  const xml = await sheetXml(page, "Plan.xlsx")
  expect(xml).not.toContain("<f>1+1</f>")
  expect(xml).toContain("<f>1+2</f>")

  // Copied, and then without the link.
  await inSheet(page)
  await page.keyboard.press("Control+c")
  await pressCell(page, 1, 1)
  await page.keyboard.press("Control+v")
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ", B1: "Ideas.typ", B2: "Ideas.typ" })
  const { x, y } = await cellAt(page, 0, 1)
  await page.mouse.click(x, y, { button: "right" })
  await frame(page).getByText("Remove link").click()
  await expect
    .poll(() => hyperlinks(page, "Plan.xlsx"))
    .toEqual({ A1: "Ideas.typ", B2: "Ideas.typ" })
  const formulas = (await sheetXml(page, "Plan.xlsx")).match(/<f>1\+2<\/f>/g)
  expect(formulas).toHaveLength(2)
})
