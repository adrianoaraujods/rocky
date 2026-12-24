import { describe, expect, it } from "vitest"

import {
  DEFAULT_CSV_FORMAT,
  parseCsv,
  readField,
  serializeCsv,
  writeField,
} from "./csv.ts"

const texts = (input: string) =>
  parseCsv(input).rows.map((row) => row.fields.map(readField))

describe("parseCsv", () => {
  it("reads rows of fields", () => {
    expect(texts("a,b,c\n1,2,3\n")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ])
  })

  it("keeps commas, quotes and line breaks inside quoted fields", () => {
    expect(texts('"a,1","say ""hi""","two\nlines"\r\nx,y,z')).toEqual([
      ["a,1", 'say "hi"', "two\nlines"],
      ["x", "y", "z"],
    ])
    expect(texts('"""a""",""\n')).toEqual([['"a"', ""]])
  })

  it("takes a quote inside a plain field for what it is", () => {
    expect(texts('5" pipe,2\n"a" b,3\n')).toEqual([
      ['5" pipe', "2"],
      ["a b", "3"],
    ])
  })

  it("closes a quote the file leaves open", () => {
    expect(parseCsv('a,"b\nc').rows).toEqual([{ fields: ["a", '"b\nc"'] }])
  })

  it("keeps empty fields and a last row without a line break", () => {
    expect(texts("a,,c\n,,")).toEqual([
      ["a", "", "c"],
      ["", "", ""],
    ])
  })

  it("drops a byte order mark and reads an empty file as no rows", () => {
    expect(texts("\uFEFFa,b")).toEqual([["a", "b"]])
    expect(texts("")).toEqual([])
  })

  it("finds the separator, also beside decimal commas", () => {
    expect(texts("a;b;c\n1,5;2;3")).toEqual([
      ["a", "b", "c"],
      ["1,5", "2", "3"],
    ])
    expect(parseCsv("1,5;2,5\n3,1;4,2\n").format.separator).toBe(";")
    expect(parseCsv("Doe, Jo;1\nRoe, Al;2\n").format.separator).toBe(";")
    expect(parseCsv("a\tb\n1,5\t2\n").format.separator).toBe("\t")
  })

  it.each([
    "a,b;c,d\n",
    "id,a;b;c\n1,x\n",
    "1,a;b\n2,c;d\n",
    '"a;b",c\n"d;e",f\n',
    '"1","Doe; Jo"\n"2","Roe; Al"\n',
    'x,"say ""a;b"""\ny,"c;d"\n',
    "just one column\n",
    "1,2\n3,4\n",
  ])("takes the comma for the separator of %j", (text) => {
    expect(parseCsv(text).format.separator).toBe(",")
  })

  it("tells the line breaks, the final one and uneven rows", () => {
    expect(parseCsv("a,b\r\n1,2").format).toEqual({
      separator: ",",
      lineBreak: "\r\n",
      endsInBreak: false,
      rectangular: true,
    })
    expect(parseCsv("a\rb\r").format.lineBreak).toBe("\r")
    expect(parseCsv("a,b\n1\n").format.rectangular).toBe(false)
  })
})

describe("serializeCsv", () => {
  it("quotes only the fields that need it", () => {
    const fields = ["a", "b,c", 'd"e', "f\ng", "h;i"]
    const write = (separator: "," | ";") =>
      fields.map((field) => writeField(field, { separator })).join(separator)
    expect(write(",")).toBe('a,"b,c","d""e","f\ng",h;i')
    expect(write(";")).toBe('a;b,c;"d""e";"f\ng";"h;i"')
  })

  it("writes back exactly what it read", () => {
    for (const text of [
      "a,b\n1,2\n",
      "a;b\r\n1,5;\r\n",
      'a\tb\n"q"\t""',
      "title\n\na,b\n1\n",
      "a\r\nb\nc\r\nd",
      "\n",
      "",
    ]) {
      const { rows, format } = parseCsv(text)
      expect(serializeCsv(rows, format)).toBe(text)
    }
  })

  it("writes nothing for no rows", () => {
    expect(serializeCsv([], DEFAULT_CSV_FORMAT)).toBe("")
  })
})
