/**
 * The files the plugin edits, read and written through `window.rocky`. Pure
 * apart from the `vault` it is given, so it is tested with a fake one.
 */
import {
  type CsvFormat,
  DEFAULT_CSV_FORMAT,
  parseCsv,
  serializeCsv,
} from "./csv.ts"
import {
  type Workbook,
  emptyWorkbook,
  rowsFromWorkbook,
  workbookFromRows,
  workbookKey,
} from "./workbook.ts"

export type Vault = {
  read(path: string): Promise<string>
  readBytes(path: string): Promise<Uint8Array>
  write(path: string, text: string): Promise<void>
  writeBytes(path: string, bytes: Uint8Array): Promise<void>
}

export type FileKind = "xlsx" | "csv"

/** ExcelJS runs when a workbook needs it: a `.csv` file never does. */
const xlsx = () => import("./xlsx.ts")

/** What kind of spreadsheet `path` is, or nothing for any other file. */
export function kindOf(path: string): FileKind | undefined {
  const dot = path.lastIndexOf(".")
  if (dot < 0) return undefined
  const extension = path.slice(dot + 1).toLowerCase()
  return extension === "xlsx" || extension === "csv" ? extension : undefined
}

/** What the user is told about the format they are editing. */
export const WARNINGS: Record<FileKind, string> = {
  xlsx: "Saving keeps values, formulas, names, links, cell formatting, row and column sizes, hidden and frozen parts, conditional formatting, data validation, comments and print settings. Comments and the effects of conditional formatting and data validation do not show here. What is lost when the file is saved here: charts, pictures, shapes, sparklines, pivot tables, tables, filters, conditional formatting of the newest kinds (about other sheets, some icons and bars), groups, protection, page breaks, formats of whole rows and columns, links to other workbooks, and rules about cells you move or delete. Keep a copy of files that use those.",
  csv: "A .csv file holds the values of one sheet. Only the first sheet is saved, formulas are saved as their results and formatting is lost.",
}

/**
 * The workbook in the file at `path`. An empty file is a new workbook
 * (`isNew`): a valid `.xlsx` is never empty, so the page writes one into it.
 * `format` is how a `.csv` file is written, for `saveWorkbook` to keep.
 */
export async function openWorkbook(
  vault: Vault,
  path: string,
  kind: FileKind,
): Promise<{ workbook: Workbook; isNew: boolean; format?: CsvFormat }> {
  if (kind === "csv") {
    const { rows, format } = parseCsv(await vault.read(path))
    const workbook =
      rows.length > 0 ? workbookFromRows(rows, format) : emptyWorkbook()
    return { workbook, isNew: false, format }
  }
  const bytes = await vault.readBytes(path)
  if (bytes.length === 0) return { workbook: emptyWorkbook(), isNew: true }
  const { readXlsx } = await xlsx()
  return { workbook: await readXlsx(bytes), isNew: false }
}

/**
 * What makes two workbooks the same file. A `.csv` holds what is shown, so a
 * formula's new result changes it.
 */
export function fileKey(
  workbook: Workbook,
  kind: FileKind,
  format: CsvFormat = DEFAULT_CSV_FORMAT,
): string {
  return kind === "csv"
    ? serializeCsv(rowsFromWorkbook(workbook, format), format)
    : workbookKey(workbook)
}

/** Saves `workbook` as the file at `path`, a `.csv` in the `format` it had. */
export async function saveWorkbook(
  vault: Vault,
  path: string,
  kind: FileKind,
  workbook: Workbook,
  format: CsvFormat = DEFAULT_CSV_FORMAT,
): Promise<void> {
  if (kind === "csv") {
    await vault.write(path, fileKey(workbook, kind, format))
    return
  }
  const { writeXlsx } = await xlsx()
  await vault.writeBytes(path, await writeXlsx(workbook))
}
