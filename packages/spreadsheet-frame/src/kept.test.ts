import type { IWorkbookData } from "@univerjs/presets"
import { describe, expect, it } from "vitest"

import { elementsIn } from "./kept.ts"
import {
  type CellMove,
  cellMoveOf,
  fromUniver,
  toUniver,
  withMove,
} from "./univer-data.ts"
import type { Workbook } from "./workbook.ts"
import { readXlsx, writeXlsx } from "./xlsx.ts"
import { unzip, zip } from "./zip-fixture.ts"

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const OFFICE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships"
const NAMESPACES = `xmlns="${MAIN}" xmlns:r="${OFFICE}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main" xmlns:xr="http://schemas.microsoft.com/office/spreadsheetml/2014/revision"`

/** Columns A to D of rows 1 to 9, each with its own number. */
const CELLS = `<sheetData>${Array.from(
  { length: 9 },
  (_row, row) =>
    `<row r="${row + 1}">${["A", "B", "C", "D"]
      .map(
        (column, at) =>
          `<c r="${column}${row + 1}"><v>${row * 10 + at}</v></c>`,
      )
      .join("")}</row>`,
).join("")}</sheetData>`

type Parts = {
  /** The XML of each sheet, by its name, between its first and last tag. */
  sheets: Record<string, string>
  /** Attributes of the `<sheet>` elements, by name. */
  states?: Record<string, string>
  names?: string
  files?: Record<string, string>
}

/** An `.xlsx` as another program writes it. */
function fileWith({ sheets, states = {}, names = "", files = {} }: Parts) {
  const all = Object.entries(sheets)
  const rels = all.map(
    (_sheet, index) =>
      `<Relationship Id="rId${index + 1}" Type="${OFFICE}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  )
  return zip({
    "_rels/.rels": `${HEAD}<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets>${all
      .map(
        ([name], index) =>
          `<sheet name="${name}" sheetId="${index + 1}" ${states[name] ?? ""} r:id="rId${index + 1}"/>`,
      )
      .join(
        "",
      )}</sheets>${names && `<definedNames>${names}</definedNames>`}</workbook>`,
    "xl/_rels/workbook.xml.rels": `${HEAD}<Relationships xmlns="${PACKAGE}">${rels.join("")}<Relationship Id="rId90" Type="${OFFICE}/styles" Target="styles.xml"/><Relationship Id="rId91" Type="${OFFICE}/theme" Target="theme/theme1.xml"/></Relationships>`,
    ...Object.fromEntries(
      all.map(([, xml], index) => [
        `xl/worksheets/sheet${index + 1}.xml`,
        `${HEAD}<worksheet ${NAMESPACES}>${xml}</worksheet>`,
      ]),
    ),
    ...files,
  })
}

type Snapshot = IWorkbookData
type Lines = Record<number, unknown>

/** `lines` with `count` more at `at`, or without -`count`. */
function shifted<T>(
  lines: Record<number, T> | undefined,
  at: number,
  count: number,
) {
  return Object.fromEntries(
    Object.entries(lines ?? {}).flatMap(([key, value]) => {
      const line = Number(key)
      if (line < at) return [[line, value]]
      if (count < 0 && line < at - count) return []
      return [[line + count, value]]
    }),
  ) as Record<number, T>
}

/** Adds rows to a sheet as Univer does, or removes them. */
function shiftRows(data: Snapshot, id: string, at: number, count: number) {
  const sheet = data.sheets[id]
  if (!sheet) throw new Error(`No sheet ${id}`)
  sheet.cellData = shifted(sheet.cellData as Lines, at, count) as never
  sheet.rowData = shifted(sheet.rowData as Lines, at, count) as never
}

function shiftColumns(data: Snapshot, id: string, at: number, count: number) {
  const sheet = data.sheets[id]
  if (!sheet) throw new Error(`No sheet ${id}`)
  sheet.cellData = Object.fromEntries(
    Object.entries(sheet.cellData ?? {}).map(([row, cells]) => [
      row,
      shifted(cells as Lines, at, count),
    ]),
  ) as never
  sheet.columnData = shifted(sheet.columnData as Lines, at, count) as never
}

const range = (
  startRow: number,
  endRow: number,
  startColumn: number,
  endColumn = startColumn,
) => ({ startRow, endRow, startColumn, endColumn })

/** The files of an `.xlsx` that was opened, changed by `edit` and saved. */
async function save(
  bytes: Uint8Array,
  edit: (data: Snapshot) => CellMove[] | void = () => {},
) {
  const workbook = await readXlsx(bytes)
  const data = structuredClone(toUniver(workbook, "a.xlsx"))
  const moves = edit(data) ?? []
  const saved = fromUniver(data, undefined, moves)
  return {
    workbook,
    data,
    files: await unzip(await writeXlsx(saved)),
  }
}

const SHEET = "xl/worksheets/sheet1.xml"
const BOOK = "xl/workbook.xml"
const namesIn = (xml = "") =>
  elementsIn(xml, "definedName").map((each) =>
    each
      .replace(/<\/?definedName ?/g, "")
      .replace(/^name=/, "")
      .slice(0, -1),
  )

const namesFile = (names: string) =>
  fileWith({ sheets: { "My data": CELLS, Other: CELLS }, names })

describe("names in an .xlsx", () => {
  const NAMES = [
    `<definedName name="Total">'My data'!$A$2</definedName>`,
    `<definedName name="Column">'My data'!$B:$B</definedName>`,
    `<definedName name="Rate" comment="a &amp; b">0.2</definedName>`,
    `<definedName name="Local" localSheetId="1" hidden="1">Other!$A$1</definedName>`,
    `<definedName name="Grows">OFFSET('My data'!$A$1,0,0,COUNTA('My data'!$A:$A),1)</definedName>`,
    `<definedName name="Until">'My data'!$A$1:INDEX('My data'!$A:$A,3)</definedName>`,
    `<definedName name="Missing">IF('My data'!$A$1&gt;0,1,#N/A)</definedName>`,
    `<definedName name="Text">&quot;a&lt;b&quot;</definedName>`,
  ]

  it("are kept as they are", async () => {
    const { files } = await save(namesFile(NAMES.join("")))
    expect(namesIn(files[BOOK])).toEqual(namesIn(NAMES.join("")))
  })

  it("are given to the editor, which works out formulas with them", async () => {
    const { data } = await save(namesFile(NAMES.join("")))
    const names = Object.values(
      JSON.parse(data.resources?.[0]?.data ?? "{}") as Record<
        string,
        Record<string, unknown>
      >,
    )
    expect(names[0]).toMatchObject({
      name: "Total",
      formulaOrRefString: "'My data'!$A$2",
      localSheetId: "AllDefaultWorkbook",
    })
    expect(names[2]).toMatchObject({ formulaOrRefString: "=0.2" })
    expect(names[3]).toMatchObject({ localSheetId: "sheet-2", hidden: true })
  })

  it("leave out what would damage the file", async () => {
    const lost = [
      `<definedName name="Table">Table1[Net]</definedName>`,
      `<definedName name="Book">[1]Data!$A$1</definedName>`,
      `<definedName name="Macro" function="1" vbProcedure="1">#N/A</definedName>`,
      `<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'My data'!$A$1:$B$9</definedName>`,
      `<definedName name="Gone">Missing!$A$1</definedName>`,
    ]
    const { files } = await save(namesFile(lost.join("") + NAMES[0]))
    expect(namesIn(files[BOOK])).toEqual(namesIn(NAMES[0]))
  })

  it("follow a removed sheet", async () => {
    const { files } = await save(namesFile(NAMES.join("")), (data) => {
      data.sheetOrder.shift()
      delete data.sheets["sheet-1"]
    })
    expect(namesIn(files[BOOK])).toEqual([
      `"Rate" comment="a &amp; b">0.2`,
      `"Local" localSheetId="0" hidden="1">Other!$A$1`,
      `"Text">&quot;a&lt;b&quot;`,
    ])
  })
})

describe("what a sheet of an .xlsx prints", () => {
  const PRINT = `<printOptions horizontalCentered="1"/><pageMargins left="1" right="1" top="0.5" bottom="0.5" header="0.1" footer="0.1"/><pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/><headerFooter><oddHeader>&amp;CReport &amp;P</oddHeader></headerFooter>`
  const NAMES = `<definedName name="_xlnm.Print_Area" localSheetId="0">S!$A$2:$C$9,S!$E$1:$F$3</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">S!$A:$B,S!$1:$2</definedName>`
  const file = fileWith({
    sheets: {
      S: `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>${CELLS}${PRINT.replace("<pageSetup", '<pageSetup r:id="rId9"')}`,
    },
    names: NAMES,
  })

  it("is kept, with how it does", async () => {
    const { files, data } = await save(file)
    expect(files[SHEET]).toContain(`</sheetData>${PRINT}</worksheet>`)
    expect(files[SHEET]).toContain('<pageSetUpPr fitToPage="1"/>')
    expect(namesIn(files[BOOK])).toEqual(namesIn(NAMES))
    // The editor would list them among the user's own.
    expect(data.resources).toBeUndefined()
  })

  it("moves with the rows and columns, and the sheet's name", async () => {
    const { files } = await save(file, (data) => {
      shiftRows(data, "sheet-1", 0, 1)
      shiftColumns(data, "sheet-1", 1, -1)
      Object.assign(data.sheets["sheet-1"] ?? {}, { name: "New name" })
    })
    expect(namesIn(files[BOOK])).toEqual([
      `"_xlnm.Print_Area" localSheetId="0">'New name'!$A$3:$B$10,'New name'!$D$2:$E$4`,
      `"_xlnm.Print_Titles" localSheetId="0">'New name'!$A:$A,'New name'!$2:$3`,
    ])
  })
})

describe("hidden parts of an .xlsx", () => {
  const file = fileWith({
    sheets: {
      Shown: `<cols><col min="2" max="2" width="12" hidden="1" customWidth="1"/><col min="8" max="16384" width="0" hidden="1"/></cols><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2" hidden="1"><c r="A2"><v>2</v></c></row><row r="5" hidden="true"/></sheetData>`,
      Hidden: CELLS,
      Secret: CELLS,
    },
    states: { Hidden: 'state="hidden"', Secret: 'state="veryHidden"' },
  })

  it("stay hidden", async () => {
    const { files } = await save(file)
    expect(files[BOOK]).toMatch(/name="Shown" state="visible"/)
    expect(files[BOOK]).toMatch(/name="Hidden"[^>]* state="hidden"/)
    expect(files[BOOK]).toMatch(/name="Secret"[^>]* state="veryHidden"/)
    const [read] = (await readXlsx(zip(files))).sheets
    expect(read?.rows).toEqual({ 1: { hidden: true }, 4: { hidden: true } })
    expect(read?.hiddenColumns).toHaveLength(1 + 16_384 - 7)
    expect(read?.columnWidths[1]).toBe(89)
  })

  it("look hidden in the sheet, and move with it", async () => {
    const { files, data } = await save(file, (snapshot) => {
      expect(snapshot.sheets["sheet-1"]?.rowData?.[1]?.hd).toBe(1)
      expect(snapshot.sheets["sheet-1"]?.columnData?.[1]?.hd).toBe(1)
      shiftRows(snapshot, "sheet-1", 0, 1)
    })
    expect(data.sheetOrder.map((id) => data.sheets[id]?.hidden)).toEqual([
      undefined,
      1,
      2,
    ])
    const [read] = (await readXlsx(zip(files))).sheets
    expect(read?.rows).toEqual({ 2: { hidden: true }, 5: { hidden: true } })
  })

  it("stay hidden when they have no size, or are all but the used rows", async () => {
    const sheet = `<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/><cols><col min="2" max="2" width="0" customWidth="1"/><col min="3" max="3" style="0"/></cols><sheetData><row r="1" ht="0" customHeight="1"><c r="A1"><v>1</v></c></row></sheetData>`
    const { files } = await save(fileWith({ sheets: { S: sheet } }))
    const [read] = (await readXlsx(zip(files))).sheets
    expect(read?.rows).toEqual({ 0: { hidden: true } })
    expect(read?.hiddenColumns).toEqual([1])
    expect(files[SHEET]).toMatch(/<sheetFormatPr [^>]*zeroHeight="1"/)
  })

  it("leave the blank rows that show between rows hidden by default", async () => {
    const sheet = `<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"/><row r="4"><c r="A4"><v>1</v></c></row><row r="5"/></sheetData>`
    const rowsAfter = async (edit?: Parameters<typeof save>[1]) => {
      const { files } = await save(fileWith({ sheets: { S: sheet } }), edit)
      return [...(files[SHEET] ?? "").matchAll(/<row r="(\d+)"([^>]*)>/g)].map(
        ([, row, rest]) => (rest?.includes("hidden") ? `-${row}` : row),
      )
    }
    expect(await rowsAfter()).toEqual(["1", "2", "-3", "4", "5"])
    expect(
      await rowsAfter((data) => {
        expect(data.sheets["sheet-1"]?.rowData?.[2]?.hd).toBe(1)
        shiftRows(data, "sheet-1", 1, 1)
      }),
    ).toEqual(["1", "2", "3", "-4", "5", "6"])
  })

  it("do not end up past the last column", async () => {
    const { files } = await save(file, (data) =>
      shiftColumns(data, "sheet-1", 0, 1),
    )
    expect(files[SHEET]).toContain('max="16384"')
    expect(files[SHEET]).not.toContain("16385")
  })

  it("open on a sheet that shows", async () => {
    const { files } = await save(file, (data) => {
      data.sheetOrder.reverse()
    })
    expect(files[BOOK]).toContain('activeTab="2"')
  })

  it("do not leave a file that shows no sheet, which Excel refuses", async () => {
    const { files } = await save(file, (data) => {
      data.sheetOrder.shift()
      delete data.sheets["sheet-1"]
    })
    expect(files[BOOK]).toMatch(/name="Hidden"[^>]* state="visible"/)
    expect(files[BOOK]).toMatch(/name="Secret"[^>]* state="veryHidden"/)
  })
})

const viewFile = (view: string, rest = "") =>
  fileWith({
    sheets: {
      S: `<sheetPr><tabColor theme="5" tint="0.5"/></sheetPr><sheetViews>${view}</sheetViews><sheetFormatPr defaultColWidth="20" defaultRowHeight="18"/>${rest || CELLS}`,
    },
  })

describe("the view of a sheet of an .xlsx", () => {
  const FROZEN = `<sheetView showGridLines="0" rightToLeft="1" zoomScale="80" zoomScaleNormal="80" workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/></sheetView>`

  it("keeps frozen panes, zoom, gridlines, tab colour and default sizes", async () => {
    const { files, data } = await save(viewFile(FROZEN))
    expect(files[SHEET]).toMatch(
      /<pane xSplit="1" ySplit="2" topLeftCell="B3"[^>]* state="frozen"/,
    )
    for (const each of [
      'showGridLines="0"',
      'rightToLeft="1"',
      'zoomScale="80"',
      '<tabColor theme="5" tint="0.5"/>',
      'defaultColWidth="20"',
      'defaultRowHeight="18"',
    ])
      expect(files[SHEET]).toContain(each)
    expect(data.sheets["sheet-1"]).toMatchObject({
      freeze: { startRow: 2, startColumn: 1, ySplit: 2, xSplit: 1 },
      showGridlines: 0,
      tabColor: "#f6be98",
      defaultColumnWidth: 145,
    })
  })

  it("follows panes and a tab colour set in the editor", async () => {
    const { files } = await save(viewFile(FROZEN), (data) => {
      Object.assign(data.sheets["sheet-1"] ?? {}, {
        freeze: { startRow: -1, startColumn: 3, ySplit: 0, xSplit: 3 },
        tabColor: "#00ff00",
      })
    })
    expect(files[SHEET]).toMatch(/<pane xSplit="3"[^>]* topLeftCell="D1"/)
    expect(files[SHEET]).toContain('<tabColor rgb="FF00FF00"/>')
  })

  it("keeps the row heights that were set, and shows the fitted ones", async () => {
    const rows = `<sheetData><row r="1" ht="30" customHeight="1"><c r="A1"><v>1</v></c></row><row r="2" ht="45"><c r="A2"><v>2</v></c></row></sheetData>`
    const { files, data } = await save(viewFile(FROZEN, rows))
    expect(files[SHEET]).toMatch(/<row r="1"[^>]* ht="30" customHeight="1"/)
    expect(files[SHEET]).not.toMatch(/<row r="2"[^>]* ht=/)
    expect(data.sheets["sheet-1"]?.rowData).toMatchObject({
      0: { h: 40, ia: 0 },
      1: { ah: 60, ia: 1 },
    })
  })
})

const condition = (sqref: string, formula: string) =>
  `<conditionalFormatting sqref="${sqref}"><cfRule type="expression" dxfId="1" priority="2"><formula>${formula}</formula></cfRule></conditionalFormatting>`

const check = (sqref: string, formula: string) =>
  `<dataValidation type="list" allowBlank="1" sqref="${sqref}"><formula1>${formula}</formula1></dataValidation>`

const rulesIn = (xml = "") => [
  ...elementsIn(xml, "conditionalFormatting"),
  ...elementsIn(xml, "dataValidation"),
]
/** The rules of the first sheet after `edit`. */

const move = (
  data: Snapshot,
  from: ReturnType<typeof range>,
  to: ReturnType<typeof range>,
) =>
  cellMoveOf(data, {
    fromRange: from,
    toRange: to,
    from: { subUnitId: "sheet-1" },
    to: { subUnitId: "sheet-1" },
  }) as CellMove

describe("the rules of an .xlsx", () => {
  const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="1"><font><sz val="10"/><name val="Arial"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellXfs><dxfs count="2"><dxf><font><b/><color rgb="FF9C0006"/></font></dxf><dxf><numFmt numFmtId="170" formatCode="0.0&quot;x&quot;"/><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs></styleSheet>`
  const file = (rules: string, other = CELLS) =>
    fileWith({
      sheets: { S: CELLS + rules, Lists: other },
      files: { "xl/styles.xml": STYLES },
    })
  const after = async (
    rules: string[],
    edit?: Parameters<typeof save>[1],
  ): Promise<string[]> => {
    const conditions = rules.filter((each) => each.startsWith("<c"))
    const checks = rules.filter((each) => each.startsWith("<d"))
    const { files } = await save(
      file(
        `${conditions.join("")}<dataValidations count="${checks.length}">${checks.join("")}</dataValidations>`,
      ),
      edit,
    )
    return rulesIn(files[SHEET])
  }

  it("are kept as they are, with their styles, in the place Excel wants them", async () => {
    const rules = [
      `<conditionalFormatting sqref="A1:A9 C1:C9"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>5</formula></cfRule><cfRule type="colorScale" priority="3"><colorScale><cfvo type="min"/><cfvo type="num" val="$D$1"/><color rgb="FFF8696B"/><color theme="4"/></colorScale></cfRule></conditionalFormatting>`,
      condition("B2:B1048576", "AND(B2&lt;&gt;&quot;&quot;,$A2&gt;B1)"),
      check("D1:D1048576", "Lists!$A$1:$A$9"),
      check("A1:C3", "&quot;a,b&quot;"),
    ]
    const { files } = await save(
      file(
        `<mergeCells count="1"><mergeCell ref="F1:G1"/></mergeCells>${rules.slice(0, 2).join("")}<dataValidations count="2">${rules.slice(2).join("")}</dataValidations>`,
      ),
    )
    expect(rulesIn(files[SHEET])).toEqual(rules)
    expect(files[SHEET]).toMatch(
      /<\/mergeCells><conditionalFormatting.*<\/dataValidations><pageMargins/,
    )
    const styles = files["xl/styles.xml"] ?? ""
    expect(elementsIn(styles, "dxf")).toEqual([
      `<dxf><font><b/><color rgb="FF9C0006"/></font></dxf>`,
      `<dxf><numFmt numFmtId="164" formatCode="0.0&quot;x&quot;"/><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>`,
    ])
    expect(elementsIn(styles, "font")[0]).toMatch(/"10".*"Arial"/)
  })

  it("on a sheet with no cells are kept too", async () => {
    const { files } = await save(
      fileWith({ sheets: { S: `<sheetData/>${condition("A1:A5", "A1=1")}` } }),
    )
    expect(rulesIn(files[SHEET])).toEqual([condition("A1:A5", "A1=1")])
  })

  it("are read from where only newer programs look", async () => {
    const newer = `<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}"><x14:dataValidations count="1"><x14:dataValidation type="list" allowBlank="1" xr:uid="{1}"><x14:formula1><xm:f>Lists!$A$1:$A$3</xm:f></x14:formula1><xm:sqref>B2:B5</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>`
    const { files } = await save(
      file(
        `<dataValidations count="1"><dataValidation type="list" sqref="A1"><mc:AlternateContent><mc:Choice Requires="x12ac"><x12ac:list xmlns:x12ac="x">a</x12ac:list></mc:Choice><mc:Fallback><formula1>"a"</formula1></mc:Fallback></mc:AlternateContent></dataValidation></dataValidations>${newer}`,
      ),
    )
    expect(rulesIn(files[SHEET])).toEqual([
      `<dataValidation type="list" sqref="A1"><formula1>&quot;a&quot;</formula1></dataValidation>`,
      `<dataValidation sqref="B2:B5" type="list" allowBlank="1"><formula1>Lists!$A$1:$A$3</formula1></dataValidation>`,
    ])
  })

  it("move with rows and columns, and with other sheets they name", async () => {
    const rules = [
      condition("B2:B9", "B2&gt;$D$5"),
      check("A3:A4", "Lists!$A$2:$A$5"),
    ]
    expect(
      await after(rules, (data) => {
        shiftRows(data, "sheet-1", 2, 2)
        shiftColumns(data, "sheet-1", 0, 1)
        shiftRows(data, "sheet-2", 3, -1)
        Object.assign(data.sheets["sheet-2"] ?? {}, { name: "It's" })
      }),
    ).toEqual([
      condition("C2:C11", "C2&gt;$E$7"),
      check("B5:B6", "'It''s'!$A$2:$A$4"),
    ])
  })

  it("start at the first cell that is left", async () => {
    expect(
      await after([condition("B2:C9", "AND(B2&gt;$A2,B1=1)")], (data) => {
        shiftRows(data, "sheet-1", 1, -2)
      }),
    ).toEqual([condition("B2:C7", "AND(B2&gt;$A2,B1=1)")])
  })

  it("go when their cells, or what they look at, are gone", async () => {
    const rules = [
      condition("A2:A3", "TRUE"),
      condition("C1:C9", "C1&gt;$D$2"),
      condition("B1:B9", "B1&gt;$D$9"),
      check("B1", "Lists!$A$1:$A$9"),
    ]
    expect(
      await after(rules, (data) => {
        shiftRows(data, "sheet-1", 1, -2)
        data.sheetOrder.pop()
        delete data.sheets["sheet-2"]
      }),
    ).toEqual([condition("B1:B7", "B1&gt;$D$7")])
  })

  it("keep comparing with the row before when one comes in between", async () => {
    const rule = condition("A2:A9", "A2=A1")
    expect(
      await after([rule], (data) => shiftRows(data, "sheet-1", 1, 1)),
    ).toEqual([condition("A3:A10", "A3=A2")])
    expect(
      await after([rule], (data) => shiftRows(data, "sheet-1", 4, 1)),
    ).toEqual([condition("A2:A10", "A2=A1")])
  })

  it("let go of rows in another order", async () => {
    expect(
      await after(
        [condition("A1:A3", "TRUE"), condition("A7:A9", "TRUE")],
        (data) => {
          const rows = data.sheets["sheet-1"]?.rowData as Lines
          ;[rows[2], rows[4]] = [rows[4], rows[2]]
        },
      ),
    ).toEqual([condition("A7:A9", "TRUE")])
  })

  it("let go of cells that were moved, and of rules that look at them", async () => {
    const rules = [
      condition("A1:A9", "A1&gt;1"),
      condition("B1:B9", "$D$5=1"),
      condition("C1:C9", "C1&gt;1"),
    ]
    expect(
      await after(rules, (data) => {
        shiftRows(data, "sheet-1", 0, 1)
        // D5 to A3, by where they are now.
        const moves = [move(data, range(5, 5, 3), range(3, 3, 0))]
        shiftRows(data, "sheet-1", 0, 1)
        return moves
      }),
    ).toEqual([
      condition("A3:A4 A6:A11", "A3&gt;1"),
      condition("C3:C11", "C3&gt;1"),
    ])
  })

  it("forget a move that was undone", async () => {
    const rule = condition("A1:A9", "A1&gt;1")
    expect(
      await after([rule], (data) => {
        const [from, to] = [range(5, 5, 3), range(3, 3, 0)]
        const once = withMove([], move(data, from, to))
        expect(once).toHaveLength(1)
        return withMove(once, move(data, to, from))
      }),
    ).toEqual([rule])
  })

  it("go along to a copy of the sheet", async () => {
    const rules = [
      condition("A1:A9", "A1&gt;$B$2"),
      check("B1", "Lists!$A$1:$A$9"),
    ]
    const { files } = await save(
      file(
        `${rules[0]}<dataValidations count="1">${rules[1]}</dataValidations>`,
      ),
      (data) => {
        const copy = structuredClone(data.sheets["sheet-1"])
        data.sheets.copy = { ...copy, id: "copy", name: "S (2)" } as never
        data.sheetOrder.push("copy")
        shiftRows(data, "copy", 0, 1)
      },
    )
    expect(rulesIn(files[SHEET])).toEqual(rules)
    expect(rulesIn(files["xl/worksheets/sheet3.xml"])).toEqual([
      condition("A2:A10", "A2&gt;$B$3"),
      check("B2", "Lists!$A$1:$A$9"),
    ])
  })

  it("are no edit by themselves", async () => {
    const workbook: Workbook = await readXlsx(
      file(condition("A1:A9", "A1&gt;1")),
    )
    const once = fromUniver(toUniver(workbook, "a"))
    const lines = once.sheets[0]?.lines
    expect(lines?.rows).toEqual([{ from: 0, at: 0, length: 1_048_576 }])
    expect(lines?.columns).toEqual([{ from: 0, at: 0, length: 16_384 }])
  })
})

const cellOf = (data: Snapshot, column: number) =>
  data.sheets["sheet-1"]?.cellData?.[0]?.[column]

describe("the styles of an .xlsx", () => {
  const THEME = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Mine"><a:themeElements><a:clrScheme name="Mine"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="112233"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="336699"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`
  const FONTS = [
    `<font><sz val="10"/><color theme="1"/><name val="Arial"/><family val="2"/></font>`,
    `<font><b/><i/><strike/><u val="double"/><sz val="14"/><color theme="4" tint="-0.25"/><name val="Georgia"/><family val="1"/></font>`,
  ]
  const FILLS = [
    `<fill><patternFill patternType="none"/></fill>`,
    `<fill><patternFill patternType="gray125"/></fill>`,
    `<fill><patternFill patternType="solid"><fgColor theme="4"/><bgColor indexed="64"/></patternFill></fill>`,
  ]
  const BORDER = `<border><left/><right/><top style="thin"><color indexed="10"/></top><bottom style="double"><color rgb="FF00FF00"/></bottom><diagonal/></border>`
  const ALIGNMENT = `<alignment horizontal="left" vertical="top" wrapText="1" indent="2" textRotation="45"/>`
  const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="2">${FONTS.join("")}</fonts><fills count="3">${FILLS.join("")}</fills><borders count="2"><border/>${BORDER}</borders><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" applyAlignment="1">${ALIGNMENT}</xf></cellXfs></styleSheet>`
  const file = fileWith({
    sheets: {
      S: `<sheetData><row r="1"><c r="A1" s="1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1" s="1"/></row></sheetData>`,
    },
    files: { "xl/styles.xml": STYLES, "xl/theme/theme1.xml": THEME },
  })

  it("are kept whole, with the theme and the usual font", async () => {
    const { files } = await save(file)
    const styles = files["xl/styles.xml"] ?? ""
    expect(files["xl/theme/theme1.xml"]).toBe(THEME)
    expect(elementsIn(styles, "font")).toHaveLength(2)
    expect(elementsIn(styles, "font")[0]).toMatch(
      /^<font><color theme="1"\/>.*"Arial"/,
    )
    expect(elementsIn(styles, "font")[1]).toMatch(
      /<color theme="4" tint="-0.25"\/>/,
    )
    expect(styles).toContain('<u val="double"/>')
    expect(styles).toContain(FILLS[2])
    expect(styles).toContain('<top style="thin"><color indexed="10"/></top>')
    for (const each of ['indent="2"', 'textRotation="45"', 'wrapText="1"'])
      expect(styles).toContain(each)
  })

  it("are shown as far as the editor can", async () => {
    const { data } = await save(file)
    expect(cellOf(data, 0)?.s).toEqual({
      bl: 1,
      it: 1,
      ul: { s: 1 },
      st: { s: 1 },
      ff: "Georgia",
      fs: 14,
      cl: { rgb: "#264d73" },
      bg: { rgb: "#336699" },
      ht: 1,
      vt: 1,
      tb: 3,
      bd: {
        t: { s: 1, cl: { rgb: "#ff0000" } },
        b: { s: 7, cl: { rgb: "#00ff00" } },
      },
    })
    expect(data.sheets["sheet-1"]?.defaultStyle).toEqual({
      ff: "Arial",
      fs: 10,
    })
  })

  it("are kept on empty cells, also those the editor cannot show", async () => {
    const hatched = `<fill><patternFill patternType="lightUp"/></fill>`
    const { files } = await save(
      fileWith({
        sheets: {
          S: `<sheetData><row r="1"><c r="A1" s="1"/></row></sheetData>`,
        },
        files: {
          "xl/styles.xml": STYLES.replace(FILLS[2] ?? "", hatched)
            .replace(
              'fontId="1" fillId="2" borderId="1" applyAlignment="1"',
              'fontId="0" fillId="2" borderId="0"',
            )
            .replace(ALIGNMENT, ""),
        },
      }),
    )
    expect(files[SHEET]).toMatch(/<c r="A1" s="1"\/>/)
    expect(files["xl/styles.xml"]).toContain('patternType="lightUp"')
  })

  it("change the parts of a rich text only in what the user changes", async () => {
    const rich = fileWith({
      sheets: {
        S: `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><r><rPr><b/><color rgb="FF00FF00"/></rPr><t>a</t></r><r><t>b</t></r></is></c></row></sheetData>`,
      },
      files: { "xl/sharedStrings.xml": `${HEAD}<sst xmlns="${MAIN}"/>` },
    })
    const { files, workbook } = await save(rich, (data) => {
      Object.assign(cellOf(data, 0) ?? {}, { s: { cl: { rgb: "#ff0000" } } })
    })
    expect(workbook.sheets[0]?.cells[0]?.[0]?.runs).toHaveLength(2)
    const [read] = (await readXlsx(zip(files))).sheets
    expect(read?.cells[0]?.[0]?.runs).toEqual([
      { text: "a", font: { bold: true, color: { argb: "FFFF0000" } } },
      {
        text: "b",
        font: expect.objectContaining({ color: { argb: "FFFF0000" } }),
      },
    ])
  })

  it("change only in what the user changes", async () => {
    const { files } = await save(file, (data) => {
      const cell = cellOf(data, 0)
      const style = cell?.s as Record<string, unknown>
      Object.assign(style, {
        bl: 0,
        cl: { rgb: "#0000ff" },
        ht: 2,
        bd: { b: { s: 13, cl: { rgb: "#000000" } } },
        bg: null,
      })
      Object.assign(cellOf(data, 1) ?? {}, { s: { fs: 20 } })
      Object.assign(cellOf(data, 2) ?? {}, { s: { ...style, ff: "Arial" } })
    })
    const [cells] = (await readXlsx(zip(files))).sheets
    expect(cells?.cells[0]?.[0]?.s).toEqual({
      italic: true,
      underline: true,
      strike: true,
      font: "Georgia",
      size: 14,
      color: "#0000ff",
      align: "center",
      verticalAlign: "top",
      wrap: true,
      borders: { bottom: { style: "thick", color: "#000000" } },
    })
    expect(cells?.cells[0]?.[1]?.s).toEqual({ size: 20 })
    expect(cells?.cells[0]?.[2]?.s?.font).toBeUndefined()
    const styles = files["xl/styles.xml"] ?? ""
    expect(styles).toMatch(
      /<alignment horizontal="center" vertical="top" wrapText="1" indent="2" textRotation="45"/,
    )
    expect(styles).toContain('<u val="double"/>')
  })
})

const commentsIn = (files: Record<string, string>) =>
  elementsIn(files["xl/comments1.xml"] ?? "", "comment").map((each) => [
    /ref="(\w+)"/.exec(each)?.[1],
    each.replace(/<[^>]*>/g, ""),
  ])

describe("comments in an .xlsx", () => {
  const VML = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><v:shape id="_x0000_s1025" type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:Row>0</x:Row><x:Column>0</x:Column></x:ClientData></v:shape></xml>`
  const file = fileWith({
    sheets: { S: `${CELLS}<legacyDrawing r:id="rId1"/>` },
    files: {
      "xl/worksheets/_rels/sheet1.xml.rels": `${HEAD}<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${OFFICE}/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/><Relationship Id="rId2" Type="${OFFICE}/comments" Target="../comments1.xml"/></Relationships>`,
      "xl/drawings/vmlDrawing1.vml": VML,
      "xl/comments1.xml": `${HEAD}<comments xmlns="${MAIN}"><authors><author>Ann</author></authors><commentList><comment ref="A1" authorId="0"><text><r><rPr><b/></rPr><t>Ann:</t></r><r><t xml:space="preserve"> check</t></r></text></comment><comment ref="F20" authorId="0"><text><r><t>empty cell</t></r></text></comment><comment ref="B2" authorId="0"><text><t>not in runs</t></text></comment></commentList></comments>`,
    },
  })

  it("are kept, also on an empty cell, and move with it", async () => {
    const { files } = await save(file)
    expect(commentsIn(files)).toEqual([
      ["A1", "Ann: check"],
      ["B2", "not in runs"],
      ["F20", "empty cell"],
    ])
    expect(files[SHEET]).toContain("<legacyDrawing")
    const moved = await save(file, (data) => shiftRows(data, "sheet-1", 0, 1))
    expect(commentsIn(moved.files).map(([ref]) => ref)).toEqual([
      "A2",
      "B3",
      "F21",
    ])
  })
})

describe("the properties of an .xlsx", () => {
  it("are kept", async () => {
    const { files } = await save(
      fileWith({
        sheets: { S: CELLS },
        files: {
          "docProps/core.xml": `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Plan &amp; cost</dc:title><dc:creator>Ann</dc:creator><cp:keywords>a, b</cp:keywords><dcterms:created xsi:type="dcterms:W3CDTF">2020-02-03T04:05:06Z</dcterms:created></cp:coreProperties>`,
        },
      }),
    )
    const core = files["docProps/core.xml"] ?? ""
    expect(core).toContain("<dc:title>Plan &amp; cost</dc:title>")
    expect(core).toContain("<dc:creator>Ann</dc:creator>")
    expect(core).toContain("<cp:keywords>a, b</cp:keywords>")
    expect(core).toContain("2020-02-03T04:05:06Z")
  })
})

const saveTyped = async (f: string, endRow: number, custom?: object) => {
  const data = toUniver(await readXlsx(fileWith({ sheets: { S: CELLS } })), "a")
  const cells = data.sheets["sheet-1"]?.cellData as Record<number, Lines>
  ;(cells[0] ??= {})[5] = { f, v: 1, t: 2, ...(custom && { custom }) }
  const at = { startRow: 0, startColumn: 5, endRow, endColumn: 5 }
  return fromUniver(data, {
    arrayFormulaRange: { workbook: { "sheet-1": { 0: { 5: at } } } },
    arrayFormulaCellData: {
      workbook: {
        "sheet-1": { 0: { 5: { v: 1 } }, 1: { 5: { v: 2, t: 2 } } },
      },
    },
  })
}

describe("array formulas typed in the editor", () => {
  it("are saved as such when they fill cells or work on each of a range", async () => {
    const filled = await saveTyped("=A1:A2*2", 1)
    expect(filled.sheets[0]?.cells[0]?.[5]?.array).toEqual({
      rows: 2,
      columns: 1,
      values: { 1: { 0: 2 } },
    })
    const files = await unzip(await writeXlsx(filled))
    expect(files[SHEET]).toContain('<f t="array" ref="F1:F2">A1:A2*2</f>')
    const single = await saveTyped("=SUM(A1:A2*B1:B2)", 0)
    expect(single.sheets[0]?.cells[0]?.[5]?.array).toMatchObject({ rows: 1 })
  })

  it("are not made of others, nor of what the file had", async () => {
    const sum = await saveTyped("=SUM(A1:A2)", 0)
    expect(sum.sheets[0]?.cells[0]?.[5]?.array).toBeUndefined()
    const old = await saveTyped("=A2:A3*2", 1, { formula: "=A1:A2*2" })
    expect(old.sheets[0]?.cells[0]?.[5]?.array).toBeUndefined()
  })
})
