import type { SheetTable, TableAnswer } from "@rocky/spreadsheet-frame"

import { type AskFrame, frameExports } from "./frame-exports.ts"
import type { FramePageFiles } from "./plugin-frame.tsx"

/** Cells of a spreadsheet to show: `place` is what a link has after `#`. */
export type TableQuestion = { path: string; bytes: Uint8Array; place: string }

/** Reads cells of a spreadsheet as a table, or says why there is none. */
export type ReadTable = AskFrame<TableQuestion, TableAnswer>

/** Tells files apart by what is in them, not by when they were read. */
function hashOf(bytes: Uint8Array): string {
  let [one, two] = [0x9e3779b1, 0x5f356495]
  for (const byte of bytes) {
    one = Math.imul(one ^ byte, 0x01000193)
    two = Math.imul(two + byte, 0x85ebca6b) ^ (two >>> 13)
  }
  return `${bytes.length}-${one >>> 0}-${two >>> 0}`
}

const isTable = (table: unknown): table is SheetTable => {
  const { rows, columns } = (table ?? {}) as Partial<SheetTable>
  return Array.isArray(rows) && Array.isArray(columns)
}

/** Reads spreadsheets in their plugin's page, out of sight. */
export function frameTables(
  pageFiles: () => Promise<FramePageFiles>,
): ReadTable {
  const hashes = new WeakMap<Uint8Array, string>()
  const fileOf = ({ path, bytes }: TableQuestion) => {
    const hash = hashes.get(bytes) ?? hashOf(bytes)
    hashes.set(bytes, hash)
    return `${path}\0${hash}`
  }
  return frameExports({
    pageFiles,
    topic: "table",
    keyOf: (question) => `${fileOf(question)}\0${question.place}`,
    tell: (question) => ({ ...question, file: fileOf(question) }),
    read({ table, missing, nothing, of, name }) {
      if (isTable(table)) return { table }
      if (missing === "sheet" || missing === "range")
        return { missing, name: String(name) }
      if (nothing !== "empty" && nothing !== "hidden") return undefined
      return {
        nothing,
        of: of === "file" || of === "cells" ? of : "sheet",
        ...(name === undefined ? {} : { name: String(name) }),
      }
    },
  })
}
