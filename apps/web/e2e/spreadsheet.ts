// What the specs of the spreadsheet plugin share.
import type { Page } from "@playwright/test"

import {
  unzip,
  zip,
} from "../../../packages/spreadsheet-frame/src/zip-fixture.ts"

import { readBrowserVaultBytes, sidebar } from "./browser-vault.ts"

export const ON = JSON.stringify({
  enabledPlugins: ["image", "code", "markdown", "spreadsheet"],
})

export const frame = (page: Page) =>
  page.frameLocator('iframe[title="Spreadsheet (Univer)"]')

/** Presses in the middle of a cell, by zero-based row and column. */
export async function pressCell(page: Page, row: number, column: number) {
  const at = await cellAt(page, row, column)
  await page.mouse.click(at.x, at.y)
}

/** Where a cell of a new sheet is: its headers and cells have fixed sizes. */
export async function cellAt(page: Page, row: number, column: number) {
  const canvas = frame(page).locator("[id^=univer-sheet-main-canvas]")
  await canvas.waitFor()
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the sheet has no canvas")
  const [x, y] = [box.x + 46 + column * 88, box.y + 20 + row * 24]
  return { x: x + 44, y: y + 12, right: x + 88, bottom: y + 24 }
}

export const file = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true })

/** The first sheet of an .xlsx file (a zip archive), as the XML in it. */
export async function sheetXml(page: Page, path: string) {
  const bytes = await readBrowserVaultBytes(page, path)
  if (!bytes || bytes.length === 0) return ""
  const xml = (await unzip(bytes))[SHEET]
  if (xml === undefined) throw new Error("the workbook has no first sheet")
  return xml
}

export const SHEET = "xl/worksheets/sheet1.xml"

/**
 * An .xlsx file with one sheet, whose elements are `content`, and `names`. What
 * its hyperlinks lead to is in `links`: `rId1` is the first.
 */
export function xlsxWith(
  content: string,
  date1904 = false,
  names = "",
  links: string[] = [],
): number[] {
  const types = "application/vnd.openxmlformats-officedocument.spreadsheetml"
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  const rels =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  const relations = (list: [type: string, target: string][], more = "") =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
      .map(
        ([type, target], index) =>
          `<Relationship Id="rId${index + 1}" Type="${rels}/${type}" Target="${target}"${more}/>`,
      )
      .join("")}</Relationships>`
  return [
    ...zip({
      "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/><Override PartName="/${SHEET}" ContentType="${types}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/></Types>`,
      "_rels/.rels": relations([["officeDocument", "xl/workbook.xml"]]),
      "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rels}"><workbookPr${date1904 ? ' date1904="1"' : ""}/><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets>${names && `<definedNames>${names}</definedNames>`}</workbook>`,
      "xl/_rels/workbook.xml.rels": relations([
        ["worksheet", "worksheets/sheet1.xml"],
        ["styles", "styles.xml"],
      ]),
      // Cells of style 1 are dates, 2 durations, 3 text and 4 underlined.
      "xl/styles.xml": `<styleSheet xmlns="${main}"><fonts count="2"><font/><font><u/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="46" applyNumberFormat="1"/><xf numFmtId="49" applyNumberFormat="1"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
      [SHEET]: `<worksheet xmlns="${main}" xmlns:r="${rels}">${content}</worksheet>`,
      ...(links.length > 0
        ? {
            "xl/worksheets/_rels/sheet1.xml.rels": relations(
              links.map((link) => ["hyperlink", link]),
              ' TargetMode="External"',
            ),
          }
        : {}),
    }),
  ]
}
