import { kindOf, openWorkbook } from "./file.ts"
import { writeSheetRange } from "./sheet-range.ts"
import { tableOf } from "./sheet-table.ts"
import type { SheetName } from "./table-message.ts"
import type { Workbook } from "./workbook.ts"

// Sheets as tables, for the notes that embed them: the app opens this page out
// of sight and asks for them by message, with the file's bytes. The page has no
// way to reach the vault then, so nothing is ever written.

const refuse = async () => {
  throw new Error("An embedded spreadsheet is only read")
}

const read = async (path: string, bytes: Uint8Array) => {
  const kind = kindOf(path)
  if (!kind) throw new Error("Only .xlsx and .csv files can be shown.")
  const { workbook } = await openWorkbook(
    {
      read: async () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      readBytes: async () => bytes,
      write: refuse,
      writeBytes: refuse,
    },
    path,
    kind,
  )
  return workbook
}

/**
 * Answers the app's `table.export` requests, for a table or the list of sheets,
 * and says that it does.
 */
export function serveTables(parent: Window) {
  // Embeds of one file, a range each, mostly come one after another.
  let last: { file: string; workbook: Promise<Workbook> } | undefined

  const answer = async ({
    path,
    file,
    bytes,
    place,
    list,
  }: Record<string, unknown>) => {
    if (
      typeof path !== "string" ||
      typeof file !== "string" ||
      (typeof place !== "string" && list !== "sheets") ||
      !(bytes instanceof Uint8Array)
    )
      throw new Error("The request is not one for a table.")
    if (last?.file !== file) last = { file, workbook: read(path, bytes) }
    const workbook = await last.workbook
    const kind = kindOf(path) ?? "xlsx"
    if (typeof place === "string") return tableOf(workbook, kind, place)
    // The one sheet of a `.csv` file has no name for a link.
    const sheets = kind === "csv" ? [] : workbook.sheets
    return {
      sheets: sheets.map(
        ({ name }): SheetName => ({
          name,
          place: writeSheetRange({ sheet: name }),
        }),
      ),
    }
  }

  window.addEventListener("message", ({ source, data }: MessageEvent) => {
    if (source !== parent || data?.event !== "table.export") return
    const send = (result: object) =>
      parent.postMessage(
        {
          rocky: 1,
          event: "table.exported",
          requestId: data.requestId,
          ...result,
        },
        "*",
      )
    answer(data).then(send, (cause: unknown) =>
      send({ error: cause instanceof Error ? cause.message : String(cause) }),
    )
  })
  parent.postMessage({ rocky: 1, event: "table.exports" }, "*")
}
