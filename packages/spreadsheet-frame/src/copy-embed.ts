/**
 * "Copy embed" in the menu of selected cells, rows and columns: the text that
 * shows them in a Markdown note.
 */
import {
  ContextMenuGroup,
  ContextMenuPosition,
  ILayoutService,
  IMenuManagerService,
} from "@univerjs/preset-sheets-core"
import {
  CommandType,
  type FUniver,
  ICommandService,
  type Injector,
} from "@univerjs/presets"

import { item } from "./cell-links.ts"
import { embedPlace } from "./embed-place.ts"
import type { FileKind } from "./file.ts"
import type { Workbook } from "./workbook.ts"

const COPY = "rocky.command.copy-embed"

export type CopyEmbedOptions = {
  injector: Injector
  univerAPI: FUniver
  kind: FileKind
  /** Reads the workbook out of the editor. */
  read(): Workbook | undefined
  /** Tells the user what did not work, until what it gives is called. */
  say(message: string): () => void
}

/** The text for what is selected, or why there is none. */
type Embed = { text: string } | { problem: string }

export function installCopyEmbed({
  injector,
  univerAPI,
  kind,
  read,
  say,
}: CopyEmbedOptions) {
  /** Tells one selection from another. */
  const selection = () => {
    const sheet = univerAPI.getActiveWorkbook()?.getActiveSheet()
    const ranges = sheet?.getSelection()?.getActiveRangeList() ?? []
    return {
      sheet,
      selected: ranges.map((range) => {
        const { startRow, endRow, startColumn, endColumn } = range.getRange()
        return { startRow, endRow, startColumn, endColumn }
      }),
    }
  }
  const keyOf = ({ sheet, selected }: ReturnType<typeof selection>) =>
    JSON.stringify([sheet?.getSheetId(), selected])

  async function embedOf({
    sheet,
    selected,
  }: ReturnType<typeof selection>): Promise<Embed> {
    if (!sheet) return { problem: "No cells are selected." }
    const name = sheet.getSheetName()
    const sheets = univerAPI.getActiveWorkbook()?.getSheets() ?? []
    try {
      const found = embedPlace({
        selected,
        size: { rows: sheet.getMaxRows(), columns: sheet.getMaxColumns() },
        kind,
        name,
        names: sheets.map((one) => one.getSheetName()),
        read: () => read()?.sheets.find((one) => one.name === name),
      })
      if ("problem" in found) return found
      return { text: await window.rocky.links.embed(found.place) }
    } catch (cause) {
      const why = cause instanceof Error ? cause.message : String(cause)
      return { problem: `The embed could not be made: ${why}` }
    }
  }

  // Asked for as the menu opens: some browsers let a page copy only while it
  // handles the press itself.
  let ready: { key: string; embed: Promise<Embed>; done?: Embed } | undefined
  function prepare() {
    const now = selection()
    const mine: NonNullable<typeof ready> = {
      key: keyOf(now),
      embed: embedOf(now),
    }
    void mine.embed.then((embed) => (mine.done = embed))
    return (ready = mine)
  }

  let unsay: (() => void) | undefined
  function finish(embed: Embed) {
    unsay?.()
    unsay = undefined
    if ("problem" in embed) unsay = say(embed.problem)
    else if (!copyText(embed.text))
      unsay = say("The embed could not be copied.")
    injector.get(ILayoutService).focus()
  }

  injector.get(ICommandService).registerCommand({
    id: COPY,
    type: CommandType.COMMAND,
    handler: () => {
      const known = ready?.key === keyOf(selection()) ? ready : prepare()
      ready = undefined
      if (known.done) finish(known.done)
      else void known.embed.then(finish)
      return true
    },
  })
  const entry = {
    [ContextMenuGroup.OTHERS]: {
      [COPY]: item(COPY, "Copy embed", () => {
        prepare()
        return true
      }),
    },
  }
  injector.get(IMenuManagerService).mergeMenu({
    [ContextMenuPosition.MAIN_AREA]: entry,
    [ContextMenuPosition.ROW_HEADER]: entry,
    [ContextMenuPosition.COL_HEADER]: entry,
  })
}

/** Copies `text`; false when the browser does not let the page. */
function copyText(text: string): boolean {
  let isCopied = false
  const onCopy = (event: ClipboardEvent) => {
    // The sheet would copy its cells.
    event.stopImmediatePropagation()
    event.preventDefault()
    event.clipboardData?.setData("text/plain", text)
    isCopied = event.clipboardData !== null
  }
  // Browsers copy only when there is something selected.
  const field = document.createElement("textarea")
  field.value = text
  field.setAttribute("aria-hidden", "true")
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0"
  document.body.append(field)
  window.addEventListener("copy", onCopy, true)
  try {
    field.select()
    return document.execCommand("copy") && isCopied
  } finally {
    window.removeEventListener("copy", onCopy, true)
    field.remove()
  }
}
