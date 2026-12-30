import type {
  SheetName,
  SheetTable,
  TableAnswer,
} from "@rocky/spreadsheet-frame"

import { type AskFrame, frameExports } from "./frame-exports.ts"
import { hashOf } from "./hash.ts"
import type { FramePageFiles } from "./plugin-frame.tsx"

/** A spreadsheet; the same `bytes` are told apart from others once. */
type File = { path: string; bytes: Uint8Array }

/** Cells of a spreadsheet to show: `place` is what a link has after `#`. */
export type TableQuestion = File & { place: string }

/** What notes read of spreadsheets. */
export type Tables = {
  /** Reads cells as a table, or says why there is none. */
  read: AskFrame<TableQuestion, TableAnswer>
  /** The sheets, in order; none for a `.csv` file, whose links name none. */
  sheets(file: File): Promise<SheetName[]>
}

type Question = TableQuestion | (File & { list: "sheets" })

const isTable = (table: unknown): table is SheetTable => {
  const { rows, columns } = (table ?? {}) as Partial<SheetTable>
  return Array.isArray(rows) && Array.isArray(columns)
}

const wrong = () => new Error("The page answered something else.")

/** Reads spreadsheets in their plugin's page, out of sight. */
export function frameTables(pageFiles: () => Promise<FramePageFiles>): Tables {
  // By what is in them, not by when they were read.
  const hashes = new WeakMap<Uint8Array, string>()
  const fileOf = ({ path, bytes }: File) => {
    const hash = hashes.get(bytes) ?? hashOf(bytes)
    hashes.set(bytes, hash)
    return `${path}\0${hash}`
  }
  const ask = frameExports<Question, TableAnswer | { sheets: SheetName[] }>({
    pageFiles,
    topic: "table",
    keyOf: (question) =>
      "list" in question
        ? `${fileOf(question)}\0\0sheets`
        : `${fileOf(question)}\0${question.place}`,
    tell: (question) => ({ ...question, file: fileOf(question) }),
    read({ table, sheets, missing, nothing, of, name }) {
      if (Array.isArray(sheets))
        return {
          sheets: sheets.map((sheet) => ({
            name: String(sheet?.name),
            place: String(sheet?.place),
          })),
        }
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
  return {
    async read(question, wanted) {
      const answer = await ask(question, wanted)
      if ("sheets" in answer) throw wrong()
      return answer
    },
    async sheets(file) {
      const answer = await ask({ ...file, list: "sheets" })
      if (!("sheets" in answer)) throw wrong()
      return answer.sheets
    },
  }
}
