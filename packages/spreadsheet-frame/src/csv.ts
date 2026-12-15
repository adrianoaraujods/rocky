/**
 * Comma-separated values, as spreadsheets write them (RFC 4180): quoted
 * fields hold commas, quotes (doubled) and line breaks. Pure, so the frame's
 * file handling is tested without a browser.
 */

/** Rows of text fields. A short row is as long as its last field. */
export type CsvRows = string[][]

/** The separator a file uses: a semicolon when its first line has no comma. */
function separatorOf(text: string): "," | ";" {
  let quoted = false
  let commas = 0
  let semicolons = 0
  for (const char of text) {
    if (char === '"') quoted = !quoted
    else if (!quoted && (char === "\n" || char === "\r")) break
    else if (!quoted && char === ",") commas++
    else if (!quoted && char === ";") semicolons++
  }
  return semicolons > 0 && commas === 0 ? ";" : ","
}

export function parseCsv(input: string): CsvRows {
  const text = input.startsWith("﻿") ? input.slice(1) : input
  const separator = separatorOf(text)
  const rows: CsvRows = []
  let row: string[] = []
  let field = ""
  let quoted = false
  let started = false // something belongs to the current row
  const endField = () => {
    row.push(field)
    field = ""
  }
  const endRow = () => {
    endField()
    rows.push(row)
    row = []
    started = false
  }
  for (let index = 0; index < text.length; index++) {
    const char = text.charAt(index)
    if (quoted) {
      if (char === '"') {
        if (text.charAt(index + 1) === '"') {
          field += '"'
          index++
        } else quoted = false
      } else field += char
      continue
    }
    if (char === '"') {
      quoted = true
      started = true
    } else if (char === separator) {
      endField()
      started = true
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text.charAt(index + 1) === "\n") index++
      endRow()
    } else {
      field += char
      started = true
    }
  }
  if (started) endRow()
  return rows
}

function quote(field: string): string {
  return /[",\n\r]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field
}

/** The rows as CSV text, each row ended by a line break. */
export function serializeCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => `${row.map(quote).join(",")}\n`).join("")
}
