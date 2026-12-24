import { describe, expect, it } from "vitest"

import { fromFileNames, toFileNames } from "./function-names.ts"

describe("functions that came after the .xlsx format", () => {
  it.each([
    ["concat(A1:A2)", "_xlfn.CONCAT(A1:A2)"],
    [
      "SUM(IFS(A1,1),STDEV.S(B1:B2))",
      "SUM(_xlfn.IFS(A1,1),_xlfn.STDEV.S(B1:B2))",
    ],
    [
      "SORT(FILTER(A1:A9,B1:B9))",
      "_xlfn._xlws.SORT(_xlfn._xlws.FILTER(A1:A9,B1:B9))",
    ],
    [
      "LET(x,A1,y,x+1,x*y)",
      "_xlfn.LET(_xlpm.x,A1,_xlpm.y,_xlpm.x+1,_xlpm.x*_xlpm.y)",
    ],
    [
      "MAP(A1:A3,LAMBDA(n,n*2))+n",
      "_xlfn.MAP(A1:A3,_xlfn.LAMBDA(_xlpm.n,_xlpm.n*2))+n",
    ],
    [
      "SUM(A1:XLOOKUP(D1,B1:B9,A1:A9))",
      "SUM(A1:_xlfn.XLOOKUP(D1,B1:B9,A1:A9))",
    ],
  ])("%s is written as %s", (typed, inFile) => {
    expect(toFileNames(typed)).toBe(inFile)
    expect(fromFileNames(inFile).toLowerCase()).toBe(typed.toLowerCase())
  })

  it.each([
    "SUM(A1:A2)",
    'IF(A1="CONCAT(",1,2)',
    "'IFS('!A1+1",
    "My.IFS(A1)",
    "DAYS+1",
  ])("%s stays the same", (formula) => {
    expect(toFileNames(formula)).toBe(formula)
  })

  it("keep a prefix that could not be written back", () => {
    const unknown = "_xlfn.SOMETHING.NEW(A1)"
    expect(fromFileNames(unknown)).toBe(unknown)
  })
})
