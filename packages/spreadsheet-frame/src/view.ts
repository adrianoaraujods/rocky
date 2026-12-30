/**
 * Where the user is in the workbook: the sheet, the cells selected and how far
 * it is scrolled. The host keeps it for the page that takes this one's place
 * when something else changed the file, such as a rename of a linked note.
 */
import { ScrollCommand } from "@univerjs/preset-sheets-core"
import type { FUniver } from "@univerjs/presets"

/** How long after the last move it is told. */
const DELAY_MS = 100

/** `CommandType.MUTATION`, which moves nobody. */
const MUTATION = 2

type View = {
  sheet: string
  /** Row, column, and how many of each. */
  cells?: [number, number, number, number]
  scroll?: Record<string, number>
}

function currentView(univerAPI: FUniver): View | undefined {
  const sheet = univerAPI.getActiveWorkbook()?.getActiveSheet()
  if (!sheet) return undefined
  const range = sheet.getActiveRange()
  const { sheetViewStartRow, sheetViewStartColumn, offsetX, offsetY } =
    sheet.getScrollState()
  return {
    sheet: sheet.getSheetName(),
    cells: range
      ? [range.getRow(), range.getColumn(), range.getHeight(), range.getWidth()]
      : undefined,
    scroll: { sheetViewStartRow, sheetViewStartColumn, offsetX, offsetY },
  }
}

/** Goes to `text`, a view told before; to as much of it as is still there. */
export async function restoreView(univerAPI: FUniver, text: string) {
  const view = JSON.parse(text) as View
  const workbook = univerAPI.getActiveWorkbook()
  const sheet = workbook?.getSheetByName(view.sheet)
  if (!workbook || !sheet || sheet.isSheetHidden()) return
  workbook.setActiveSheet(sheet)
  if (view.cells) {
    const [row, column, rows, columns] = view.cells
    if (
      row + rows <= sheet.getMaxRows() &&
      column + columns <= sheet.getMaxColumns()
    )
      sheet.getRange(row, column, rows, columns).activate()
  }
  if (view.scroll) await univerAPI.executeCommand(ScrollCommand.id, view.scroll)
}

/** Tells `host` of the view as it changes; what it returns tells it now. */
export function reportView(univerAPI: FUniver, host: Window): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let told: string | undefined
  const tell = () => {
    clearTimeout(timer)
    const view = JSON.stringify(currentView(univerAPI))
    if (view === undefined || view === told) return
    told = view
    host.postMessage({ rocky: 1, event: "page.view", view }, "*")
  }
  univerAPI.addEvent(univerAPI.Event.CommandExecuted, ({ type }) => {
    if (type === MUTATION) return
    clearTimeout(timer)
    timer = setTimeout(tell, DELAY_MS)
  })
  return tell
}
