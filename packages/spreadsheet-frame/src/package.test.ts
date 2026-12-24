import type { IWorkbookData } from "@univerjs/presets"
import { describe, expect, it } from "vitest"

import { fromUniver, toUniver } from "./univer-data.ts"
import type { Workbook } from "./workbook.ts"
import { readXlsx, writeXlsx } from "./xlsx.ts"
import { unzip, zip } from "./zip-fixture.ts"

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const STRICT = "http://purl.oclc.org/ooxml/spreadsheetml/main"
const OFFICE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const STRICT_OFFICE = "http://purl.oclc.org/ooxml/officeDocument/relationships"

/** A part's relationships, each a kind and a target; their ids are `rId1`, … */
const relations = (...all: [kind: string, target: string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${all
    .map(
      ([kind, target], index) =>
        `<Relationship Id="rId${index + 1}" Type="${OFFICE}/${kind}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`

/** A workbook with the sheet "S" (`rId1`) and what `files` adds or replaces. */
const fileWith = (sheet: string, files: Record<string, string> = {}) =>
  zip({
    "_rels/.rels": relations(["officeDocument", "xl/workbook.xml"]),
    "xl/workbook.xml": `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relations(
      ["worksheet", "worksheets/sheet1.xml"],
      ["styles", "styles.xml"],
      ["sharedStrings", "sharedStrings.xml"],
    ),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${MAIN}" xmlns:r="${OFFICE}">${sheet}</worksheet>`,
    ...files,
  })

const ONE = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>`

/** What is saved of a workbook that was opened, as its parts. */
const saved = async (workbook: Workbook) =>
  unzip(await writeXlsx(fromUniver(toUniver(workbook, "a.xlsx"))))

const valuesOf = (workbook: Workbook, sheet = 0) =>
  Object.values(workbook.sheets[sheet]?.cells ?? {}).map((row) =>
    Object.values(row).map((cell) => cell.v),
  )

describe("an .xlsx whose parts another program named", () => {
  it("has its comments, also from their own folder", async () => {
    const workbook = await readXlsx(
      fileWith(`${ONE}<legacyDrawing r:id="rId1"/>`, {
        "xl/worksheets/_rels/sheet1.xml.rels": relations(
          ["vmlDrawing", "/xl/drawings/commentsDrawing1.vml"],
          ["comments", "/xl/comments/comment1.xml"],
        ),
        "xl/drawings/commentsDrawing1.vml": "<xml/>",
        "xl/comments/comment1.xml": `<comments xmlns="${MAIN}"><authors><author>Ann</author></authors><commentList><comment ref="A1" authorId="0"><text><t>check</t></text></comment></commentList></comments>`,
      }),
    )
    expect((await saved(workbook))["xl/comments1.xml"]).toContain("check")
  })

  it("has its sheets, in the order of the workbook", async () => {
    const sheet = (value: number) =>
      `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1"><v>${value}</v></c></row></sheetData></worksheet>`
    const workbook = await readXlsx(
      zip({
        "_rels/.rels": relations(["officeDocument", "/book/main.xml"]),
        "book/main.xml": `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets><sheet name="First" sheetId="7" r:id="rId2"/><sheet name="Second" sheetId="2" r:id="rId1"/></sheets></workbook>`,
        "book/_rels/main.xml.rels": relations(
          ["worksheet", "Pages/costs.xml"],
          ["worksheet", "../other/plan.xml"],
        ),
        "book/pages/Costs.xml": sheet(2),
        "other/plan.xml": sheet(1),
      }),
    )
    expect(workbook.sheets.map(({ name }) => name)).toEqual(["First", "Second"])
    expect([valuesOf(workbook), valuesOf(workbook, 1)]).toEqual([[[1]], [[2]]])
  })

  it("is refused when a sheet is not in it, which an edit would drop", async () => {
    const parts = {
      "xl/_rels/workbook.xml.rels": relations(["worksheet", "gone.xml"]),
    }
    await expect(readXlsx(fileWith(ONE, parts))).rejects.toThrow(/\.xlsx/)
    const none = { "xl/_rels/workbook.xml.rels": relations() }
    await expect(readXlsx(fileWith(ONE, none))).rejects.toThrow(/\.xlsx/)
  })

  it("has links that do not say they are not parts", async () => {
    const workbook = await readXlsx(
      fileWith(
        `${ONE}<hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>`,
        {
          "xl/worksheets/_rels/sheet1.xml.rels": relations([
            "hyperlink",
            "https://example.com/a",
          ]),
        },
      ),
    )
    expect(workbook.sheets[0]?.cells[0]?.[0]?.link?.to).toBe(
      "https://example.com/a",
    )
  })

  it("opens with tables and drawings, which are not kept", async () => {
    const workbook = await readXlsx(
      fileWith(
        `${ONE}<drawing r:id="rId1"/><tableParts count="1"><tablePart r:id="rId2"/></tableParts>`,
        {
          "xl/worksheets/_rels/sheet1.xml.rels": relations(
            ["drawing", "/xl/drawings/drawing1.xml"],
            ["table", "/xl/tables/table1.xml"],
          ),
          "xl/drawings/drawing1.xml": "<wsDr/>",
          "xl/tables/table1.xml": `<table xmlns="${MAIN}" id="1" name="T" ref="A1:A2"/>`,
        },
      ),
    )
    expect(valuesOf(workbook)).toEqual([[1]])
    expect((await saved(workbook))["xl/worksheets/sheet1.xml"]).not.toMatch(
      /<drawing|<tablePart/,
    )
  })
})

describe("the XML of an .xlsx", () => {
  it("is read with prefixes, single quotes, comments and strict names", async () => {
    const workbook = await readXlsx(
      fileWith("", {
        "xl/workbook.xml": `\ufeff<x:workbook xmlns:x='${STRICT}' xmlns:rel='${STRICT_OFFICE}'><!-- <x:sheet/> --><x:sheets><x:sheet name='S' sheetId='1' rel:id='rId1'/></x:sheets></x:workbook>`,
        "xl/worksheets/sheet1.xml": `<x:worksheet xmlns:x='${STRICT}'><x:sheetData><x:row r='1'><x:c r='A1' t='inlineStr'><x:is><x:t><![CDATA[a & b]]></x:t></x:is></x:c><x:c r='B1'><x:f>1+1</x:f><x:v>2</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
      }),
    )
    expect(workbook.sheets[0]?.cells[0]).toMatchObject({
      0: { v: "a & b" },
      1: { v: 2, f: "=1+1" },
    })
  })

  it("may leave out where rows and cells are", async () => {
    const workbook = await readXlsx(
      fileWith(
        `<sheetData><row><c><v>1</v></c><c/><c><v>3</v></c></row><row r="4"><c r="B4"><v>5</v></c><c><v>6</v></c></row><row/><row><c><v>7</v></c></row></sheetData>`,
      ),
    )
    expect(workbook.sheets[0]?.cells).toMatchObject({
      0: { 0: { v: 1 }, 2: { v: 3 } },
      3: { 1: { v: 5 }, 2: { v: 6 } },
      5: { 0: { v: 7 } },
    })
  })

  it("may have dates as text, and words for booleans", async () => {
    const workbook = await readXlsx(
      fileWith(
        `<sheetData><row r="1"><c r="A1" t="d"><v>2024-01-31</v></c><c r="B1" t="d"><v>2024-01-31T12:00:00Z</v></c><c r="C1" t="b"><v>true</v></c></row></sheetData>`,
      ),
    )
    expect(valuesOf(workbook)).toEqual([[45322, 45322.5, true]])
  })

  it("names characters it cannot hold, which stay the same", async () => {
    const strings = `<sst xmlns="${MAIN}"><si><t>a_x000D_b</t></si><si><t>_x005F_x000D_</t></si></sst>`
    const workbook = await readXlsx(
      fileWith(
        `<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData>`,
        { "xl/sharedStrings.xml": strings },
      ),
    )
    const again = (await saved(workbook))["xl/sharedStrings.xml"]
    expect(again).toContain("a_x000D_b")
    expect(again).toContain("_x005F_x000D_")
  })

  it("names them in results and in text of a cell too", async () => {
    const cells = [
      '<c r="A1" t="str"><f>CHAR(1)</f><v>_x0001_&amp;amp;</v></c>',
      '<c r="B1" t="str"><v>_x0001_&amp;amp;</v></c>',
      '<c r="C1" t="inlineStr"><is><t>_xFFFF__x005F_x0001_</t></is></c>',
    ]
    const workbook = await readXlsx(
      fileWith(`<sheetData><row r="1">${cells.join("")}</row></sheetData>`),
    )
    const values = [["\u0001&amp;", "\u0001&amp;", "\uffff_x0001_"]]
    expect(valuesOf(workbook)).toEqual(values)
    expect(valuesOf(await readXlsx(await writeXlsx(workbook)))).toEqual(values)
  })

  it("has the view of a sheet in words, as LibreOffice writes it", async () => {
    const workbook = await readXlsx(
      fileWith(
        `<sheetPr><pageSetUpPr fitToPage="true"/></sheetPr><sheetViews><sheetView showGridLines="false" workbookViewId="0"/></sheetViews>${ONE}`,
      ),
    )
    const sheet = (await saved(workbook))["xl/worksheets/sheet1.xml"]
    expect(sheet).toMatch(/showGridLines="0"/)
    expect(sheet).toMatch(/fitToPage="1"/)
  })
})

describe("the styles of another program's .xlsx", () => {
  const STYLES = `<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="0\\h"/></numFmts><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b val="0"/><sz val="10.5"/><name val="Arial"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf numFmtId="164" fontId="1" applyFont="1" applyProtection="1"><protection locked="false" hidden="false"/></xf><xf numFmtId="44"/></cellXfs></styleSheet>`
  const file = fileWith(
    `<sheetData><row r="1"><c r="A1" s="1"><v>1</v></c><c r="B1" s="2"><v>2</v></c></row></sheetData>`,
    { "xl/styles.xml": STYLES },
  )

  it("are read as they are", async () => {
    const row = (await readXlsx(file)).sheets[0]?.cells[0]
    expect(row?.[0]?.s).toEqual({ size: 10.5, numberFormat: String.raw`0\h` })
    expect(row?.[1]?.s?.numberFormat).toMatch(/^_\(\\\$\* #,##0\.00_\)/)
  })

  it("are kept", async () => {
    const styles = (await saved(await readXlsx(file)))["xl/styles.xml"]
    expect(styles).toContain(String.raw`formatCode="0\h"`)
    expect(styles).toContain('<sz val="10.5"/>')
    expect(styles).toMatch(/<protection locked="0"/)
    expect(styles).toMatch(/numFmtId="44"/)
  })

  it("keep the dollars of a format that says so", async () => {
    // Without the code, Excel shows format 44 with the computer's currency.
    const code = `_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)`
    const inFile = `formatCode="${code.replaceAll('"', "&quot;")}"`
    const styles = STYLES.replace(
      "</numFmts>",
      // As a function, for its `$&` is no pattern.
      () => `<numFmt numFmtId="44" ${inFile}/></numFmts>`,
    )
    const workbook = await readXlsx(
      fileWith(
        `<sheetData><row r="1"><c r="A1" s="2"><v>1</v></c></row></sheetData>`,
        { "xl/styles.xml": styles },
      ),
    )
    expect((await saved(workbook))["xl/styles.xml"]).toContain(inFile)
  })
})

describe("the names of sheets", () => {
  it("that are too long or alike are made to fit, and formulas follow", async () => {
    const name = "A sheet with a name of 31 chars"
    const copy = `${name} Copy`
    const sheet = { columnWidths: {}, merges: [] }
    const bytes = await writeXlsx({
      sheets: [
        { ...sheet, name, cells: { 0: { 0: { v: 1 } } } },
        { ...sheet, name: copy, cells: { 0: { 0: { v: 2 } } } },
        {
          ...sheet,
          name: "Sum",
          cells: {
            0: {
              0: { v: 3, f: `='${name}'!A1+'${copy}'!A1` },
              1: { v: 4, f: `='${copy}'!A1+SUM(Costs[Price])` },
              2: { v: "go", link: { to: `#'${copy}'!A1` } },
            },
          },
        },
      ],
    })
    const read = await readXlsx(bytes)
    const second = "A sheet with a name of 31 c (2)"
    expect(read.sheets.map((each) => each.name)).toEqual([name, second, "Sum"])
    expect(read.sheets[2]?.cells[0]).toMatchObject({
      0: { f: `='${name}'!A1+'${second}'!A1` },
      1: { f: `='${second}'!A1+SUM(Costs[Price])` },
      2: { link: { to: `#'${second}'!A1` } },
    })
  })
})

/** Text typed in a new workbook, in a colour the editor gives it. */
const typed = async (color?: string) => {
  const data: IWorkbookData = toUniver(await readXlsx(fileWith(ONE)), "a")
  const sheet = data.sheets["sheet-1"]
  Object.assign(sheet ?? {}, {
    cellData: {
      0: { 0: { v: "x", t: 1, s: { bl: 1, cl: { rgb: color } } } },
    },
  })
  return { sheet, workbook: fromUniver(data) }
}

describe("text typed in a new workbook", () => {
  it("has a font from the start, or the editor adds a colour", async () => {
    const { sheet } = await typed()
    expect(sheet?.defaultStyle).toEqual({ ff: "Calibri", fs: 11 })
  })

  it("has no colour when it has the editor's own", async () => {
    const { workbook } = await typed("#1B1C1F")
    expect(workbook.sheets[0]?.cells[0]?.[0]?.s).toEqual({ bold: true })
  })
})
