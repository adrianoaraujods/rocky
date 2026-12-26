import type { ICellData, ITextRun, ITextStyle } from "@univerjs/presets"
import { describe, expect, it } from "vitest"

import { withPlainText } from "./typed-text.ts"

const FONT: ITextStyle = { ff: "Calibri", fs: 11 }
const COLOR = { rgb: "#1B1C1F" }

function typed(
  text: string,
  textRuns: ITextRun[],
  textStyle: ITextStyle = FONT,
): ICellData {
  return {
    v: null,
    p: {
      id: "typed",
      documentStyle: { textStyle },
      body: {
        dataStream: `${text}\r\n`,
        textRuns,
        paragraphs: [{ startIndex: text.length, paragraphId: "p" }],
      },
    },
  }
}

describe("text typed in a cell", () => {
  it("is plain when only its first character lacks the sheet's font", () => {
    const cell = typed("TRUE", [
      { st: 0, ed: 1, ts: { cl: COLOR } },
      { st: 1, ed: 4, ts: { cl: COLOR, ...FONT } },
    ])
    expect(withPlainText(cell)).toEqual({ v: "TRUE", p: null })
  })

  it("is plain when only what was added has Univer's colour", () => {
    const cell = typed("Tearoom", [{ st: 3, ed: 7, ts: { cl: COLOR } }])
    expect(withPlainText(cell)).toEqual({ v: "Tearoom", p: null })
  })

  it("keeps a style that all of it has", () => {
    const red = { rgb: "#ff0000" }
    const cell = typed("Total", [
      { st: 0, ed: 1, ts: { cl: red, bl: 1 } },
      { st: 1, ed: 5, ts: { cl: red, bl: 1, ...FONT } },
    ])
    expect(withPlainText(cell)).toEqual({
      v: "Total",
      p: null,
      s: { cl: red, bl: 1 },
    })
  })

  it("keeps the usual colour where the cell has another", () => {
    const style = { ...FONT, cl: { rgb: "#ff0000" } }
    const cell = typed("Total", [{ st: 0, ed: 5, ts: { cl: COLOR } }], style)
    expect(withPlainText(cell).s).toEqual({ cl: COLOR })
  })

  it("stays rich text when a part of it looks different", () => {
    for (const runs of [
      [{ st: 0, ed: 2, ts: { bl: 1 } }],
      [{ st: 2, ed: 4, ts: { fs: 20 } }],
      [{ st: 0, ed: 4, ts: { va: 3 } }],
    ] as ITextRun[][]) {
      const cell = typed("TRUE", runs)
      expect(withPlainText(cell)).toBe(cell)
    }
  })

  it("stays as it is with several lines, or without a document", () => {
    const lines = typed("a\rb", [])
    expect(withPlainText(lines)).toBe(lines)
    const number: ICellData = { v: 12, t: 2 }
    expect(withPlainText(number)).toBe(number)
  })
})
