import { kindOf, openWorkbook } from "./file.ts"
import { tableOf } from "./sheet-table.ts"
import type { Workbook } from "./workbook.ts"

// Sheets as tables, for the notes that embed them: the app opens this page out
// of sight and asks for them by message, with the file's bytes. The page has no
// way to reach the vault then, so nothing is ever written.

/** Answers the app's `table.export` requests, and says that it does. */
export function serveTables(parent: Window) {
  // Embeds of one file, a range each, mostly come one after another.
  let last: { file: string; workbook: Promise<Workbook> } | undefined

  const read = async (path: string, bytes: Uint8Array) => {
    const kind = kindOf(path)
    if (!kind) throw new Error("Only .xlsx and .csv files can be shown.")
    const refuse = async () => {
      throw new Error("An embedded spreadsheet is only read")
    }
    const { workbook } = await openWorkbook(
      {
        read: async () =>
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        readBytes: async () => bytes,
        write: refuse,
        writeBytes: refuse,
      },
      path,
      kind,
    )
    return workbook
  }

  const answer = async ({
    path,
    file,
    bytes,
    place,
  }: Record<string, unknown>) => {
    if (
      typeof path !== "string" ||
      typeof file !== "string" ||
      typeof place !== "string" ||
      !(bytes instanceof Uint8Array)
    )
      throw new Error("The request is not one for a table.")
    if (last?.file !== file) last = { file, workbook: read(path, bytes) }
    return tableOf(await last.workbook, kindOf(path) ?? "xlsx", place)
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
