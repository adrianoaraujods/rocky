import { readFileSync } from "node:fs"

import { expect, it } from "vitest"

import { parseCsv } from "./csv.ts"
import { addressLink, csvLinkIn } from "./links.ts"
import { writeCells } from "./sheet-range.ts"
import { workbookFromRows } from "./workbook.ts"

/** The vault core reads the same cases, for backlinks and renames. */
const CASES = JSON.parse(
  readFileSync(
    new URL(
      "../../../crates/rocky-core/tests/support/csv-links.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as [csv: string, cells: string[]][]

it.each(CASES)(
  "has the links that the vault core reads in %j",
  (csv, cells) => {
    const { rows, format } = parseCsv(csv)
    const [sheet] = workbookFromRows(rows, format).sheets
    const linked = Object.entries(sheet?.cells ?? {}).flatMap(([row, line]) =>
      Object.entries(line).flatMap(([column, { v, f }]) => {
        if (f || !csvLinkIn(v) || addressLink(String(v))) return []
        const at = { startRow: Number(row), startColumn: Number(column) }
        return writeCells({ ...at, endRow: +row, endColumn: +column })
      }),
    )
    expect(linked).toEqual(cells)
  },
)
