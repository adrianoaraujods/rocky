import { describe, expect, it } from "vitest"

import { parseCsv, serializeCsv } from "./csv.ts"

describe("parseCsv", () => {
  it("reads rows of fields", () => {
    expect(parseCsv("a,b,c\n1,2,3\n")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ])
  })

  it("keeps commas, quotes and line breaks inside quoted fields", () => {
    expect(parseCsv('"a,1","say ""hi""","two\nlines"\r\nx,y,z')).toEqual([
      ["a,1", 'say "hi"', "two\nlines"],
      ["x", "y", "z"],
    ])
  })

  it("keeps empty fields and a last row without a line break", () => {
    expect(parseCsv("a,,c\n,,")).toEqual([
      ["a", "", "c"],
      ["", "", ""],
    ])
  })

  it("drops a byte order mark and reads an empty file as no rows", () => {
    expect(parseCsv("﻿a,b")).toEqual([["a", "b"]])
    expect(parseCsv("")).toEqual([])
  })

  it("reads semicolon-separated files, as Excel writes them in many locales", () => {
    expect(parseCsv("a;b;c\n1,5;2;3")).toEqual([
      ["a", "b", "c"],
      ["1,5", "2", "3"],
    ])
  })
})

describe("serializeCsv", () => {
  it("quotes only the fields that need it", () => {
    expect(serializeCsv([["a", "b,c", 'd"e', "f\ng"]])).toBe(
      'a,"b,c","d""e","f\ng"\n',
    )
  })

  it("round-trips what it writes", () => {
    const rows = [
      ["name", "note"],
      ["Ada", 'likes "quotes", commas'],
      ["", "multi\nline"],
    ]
    expect(parseCsv(serializeCsv(rows))).toEqual(rows)
  })

  it("writes nothing for no rows", () => {
    expect(serializeCsv([])).toBe("")
  })
})
