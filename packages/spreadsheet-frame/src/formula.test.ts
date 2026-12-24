import { describe, expect, it } from "vitest"

import { formulaShape, moveFormula } from "./formula.ts"

describe("a formula filled into another cell", () => {
  it("moves its relative references and keeps the absolute ones", () => {
    expect(moveFormula("=A1*2+$B$1+C$1+$D1", 2, 1)).toBe("=B3*2+$B$1+D$1+$D3")
    expect(moveFormula("=SUM(A1:B$2)", 1, 0)).toBe("=SUM(A2:B$2)")
    expect(moveFormula("=z9+aa10", 0, 1)).toBe("=AA9+AB10")
  })

  it("moves whole columns and rows", () => {
    expect(moveFormula("=SUM(A:A)+SUM($B:C)", 3, 1)).toBe("=SUM(B:B)+SUM($B:D)")
    expect(moveFormula("=SUM(1:1)+SUM($2:3)", 1, 5)).toBe("=SUM(2:2)+SUM($2:4)")
  })

  it("moves references into other sheets, not the sheets' names", () => {
    expect(moveFormula("='Q1 2024'!A1+Q1!A1+Data!$A1", 1, 0)).toBe(
      "='Q1 2024'!A2+Q1!A2+Data!$A2",
    )
    expect(moveFormula("='It''s A1'!B2+SUM(Q1:Q4!A1)", 1, 0)).toBe(
      "='It''s A1'!B3+SUM(Q1:Q4!A2)",
    )
    expect(moveFormula("=SUM(Q1!A1:Q1!B2)+SUM('Q 1'!A1:'Q 1'!B2)", 1, 0)).toBe(
      "=SUM(Q1!A2:Q1!B3)+SUM('Q 1'!A2:'Q 1'!B3)",
    )
  })

  it("leaves text, functions, numbers, names and table columns alone", () => {
    const formula =
      '=LOG10(5)&"A1 ""B2"""&1.5E3&Rate_A1&Ação1&Sales[Q1]&TRUE&#REF!'
    expect(moveFormula(formula, 1, 1)).toBe(formula)
  })

  it("has no reference left where the move goes off the sheet", () => {
    expect(moveFormula("=A1+B2", -1, 0)).toBe("=#REF!+B1")
    expect(moveFormula("=SUM(A:B)", 0, -1)).toBe("=SUM(#REF!)")
  })
})

describe("the shape of a formula", () => {
  it.each([
    ["A1:A3*2", "$B7:B9 * 2"],
    ["SUM(A:A,2:3)", "sum(#REF!,4:5)"],
    ["'My sheet'!A1+1", "Other!A1+1"],
  ])("is the same for %s and %s", (one, other) => {
    expect(formulaShape(one)).toBe(formulaShape(other))
  })

  it.each([
    ["A1:A3*2", "A1:A3*3"],
    ["LOG10(A1)", "LOG(A1)"],
    ['A1&"B1"', 'A1&"B2"'],
    ["A1+Total", "A1+Rate"],
  ])("differs for %s and %s", (one, other) => {
    expect(formulaShape(one)).not.toBe(formulaShape(other))
  })
})
