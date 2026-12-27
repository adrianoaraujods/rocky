import "@univerjs/preset-sheets-core/lib/index.css"
import {
  AFTER_CELL_EDIT,
  SheetInterceptorService,
  UniverSheetsCorePreset,
} from "@univerjs/preset-sheets-core"
import sheetsCoreEnUS from "@univerjs/preset-sheets-core/locales/en-US"
import {
  type FUniver,
  LifecycleStages,
  LocaleType,
  createUniver,
  mergeLocales,
} from "@univerjs/presets"

import { goTo, installCellLinks } from "./cell-links.ts"
import { installCopyEmbed } from "./copy-embed.ts"
import {
  type FileKind,
  WARNINGS,
  fileKey,
  kindOf,
  openWorkbook,
  saveWorkbook,
} from "./file.ts"
import {
  announceFlushable,
  handleFlushMessage,
  savesReporter,
} from "./flush-message.ts"
import { waitForUserToFocus } from "./focus.ts"
import { createSaver, saveUntilNothingLeft } from "./saver.ts"
import { serveTables } from "./serve-tables.ts"
import { withPlainText } from "./typed-text.ts"
import {
  type CellMove,
  MOVE_CELLS,
  SET_ARRAYS,
  type UniverArrays,
  arraysToUniver,
  cellMoveOf,
  fromUniver,
  toUniver,
  withMove,
} from "./univer-data.ts"
import { reportView, restoreView } from "./view.ts"
import type { Workbook } from "./workbook.ts"
import "./frame.css"

/** How long after the last edit a workbook is read from the editor, and again before it is written. */
const SNAPSHOT_DELAY_MS = 300
const SAVE_DELAY_MS = 300

/**
 * How long a frame about to go away waits for formulas before it saves without
 * their results, so that the edit itself is safe early. It then waits longer for
 * them, to save again; its tab, or the window, stays until that is done.
 */
const CALCULATION_TIMEOUT_MS = 1000
const LATE_CALCULATION_TIMEOUT_MS = 10_000

/** How long the host waits before it leaves the frame to the user again. */
const HOST_WAIT_MS = 3000

/** `CommandType.MUTATION`: a command that changes the workbook. */
const MUTATION = 2

const root = document.getElementById("root") as HTMLElement

function notice(text: string, role: "alert" | "status", dismissible: boolean) {
  const element = document.createElement("div")
  element.setAttribute("role", role)
  element.dataset.notice = role
  const message = document.createElement("span")
  message.textContent = text
  element.append(message)
  if (dismissible) {
    const button = document.createElement("button")
    button.type = "button"
    button.textContent = "Dismiss"
    button.addEventListener("click", () => element.remove())
    element.append(button)
  }
  return element
}

/** How long a page may load before it says so, as in the app's own tabs. */
const LOADING_DELAY_MS = 200

/** Has `element` say that it is loading while it is empty (`frame.css`). */
function sayLoading(element: HTMLElement) {
  const left = Math.max(0, LOADING_DELAY_MS - performance.now())
  element.style.setProperty("--loading-delay", `${left}ms`)
}

function fail(message: string) {
  root.replaceChildren(notice(message, "alert", false))
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Runs `then` once the sheet has been drawn, which going to a cell needs. */
function whenSheetShows(univerAPI: FUniver, then: () => unknown) {
  if (univerAPI.getCurrentLifecycleStage() >= LifecycleStages.Rendered)
    return then()
  const waiting = univerAPI.addEvent(
    univerAPI.Event.LifeCycleChanged,
    ({ stage }) => {
      if (stage < LifecycleStages.Rendered) return
      waiting.dispose()
      then()
    },
  )
}

async function start(
  path: string,
  kind: FileKind,
  colors: RockyColors,
  view: string | undefined,
) {
  const { workbook, isNew, format } = await openWorkbook(
    window.rocky.vault,
    path,
    kind,
  )
  const name = path.slice(path.lastIndexOf("/") + 1)

  const banner = document.createElement("div")
  banner.dataset.banner = ""
  banner.append(notice(WARNINGS[kind], "status", true))
  const editor = document.createElement("div")
  editor.dataset.editor = ""
  sayLoading(editor)
  root.replaceChildren(banner, editor)

  const { univer, univerAPI } = createUniver({
    locale: LocaleType.EN_US,
    locales: { [LocaleType.EN_US]: mergeLocales(sheetsCoreEnUS) },
    darkMode: colors.theme === "dark",
    // No worker: the frame's policy allows none, so formulas run on the page.
    presets: [UniverSheetsCorePreset({ container: editor })],
  })
  univerAPI.createWorkbook(toUniver(workbook, name))
  // oxlint-disable-next-line no-underscore-dangle -- Univer's own way in.
  const injector = univer.__getInjector()
  // There only once there is a workbook.
  injector
    .get(SheetInterceptorService)
    .writeCellInterceptor.intercept(AFTER_CELL_EDIT, {
      // Before Univer looks for numbers and dates in the text.
      priority: 1000,
      handler: (cell, _location, next) => next(cell && withPlainText(cell)),
    })
  const complaint = document.createElement("div")
  banner.append(complaint)
  const say = (message: string) => {
    const said = notice(message, "alert", true)
    complaint.replaceChildren(said)
    return () => said.remove()
  }
  const setLinkColors = installCellLinks({
    injector,
    univerAPI,
    kind,
    colors,
    say,
  })
  // Univer works out no formula that has a result, so it is told what the array
  // formulas filled.
  let arrays = arraysToUniver(workbook)
  univerAPI.syncExecuteCommand(SET_ARRAYS, arrays, { onlyLocal: true })

  let moves: CellMove[] = []
  const snapshot = (): Workbook | undefined => {
    const current = univerAPI.getActiveWorkbook()
    return current ? fromUniver(current.save(), arrays, moves) : undefined
  }
  installCopyEmbed({ injector, univerAPI, kind, read: snapshot, say })
  // What has yet to reach the file: text being typed in a cell, an edit not
  // read from the editor yet (`pending`), and what the saver holds.
  const report = savesReporter(window.parent)
  let typing = false
  let pending: ReturnType<typeof setTimeout> | undefined
  let saving = false
  const reportUnsaved = () =>
    report({
      unsaved: typing || pending !== undefined || saving,
      // Univer works out formulas and row heights with commands like those of an
      // edit, so what is `pending` may be none.
      edited: typing || saving,
    })
  const saver = createSaver<Workbook>({
    key: (document) => fileKey(document, kind, format),
    write: (document) =>
      saveWorkbook(window.rocky.vault, path, kind, document, format),
    onError: (error) => report({ error: error?.message }),
    onUnsaved(unsaved) {
      saving = unsaved
      reportUnsaved()
    },
    delayMs: SAVE_DELAY_MS,
  })
  // The workbook as loaded is what is on disk; only a change from it saves.
  const loaded = snapshot() ?? workbook
  saver.change(isNew ? { sheets: [] } : loaded)
  // A file made empty by Rocky gets its first valid content at once.
  if (isNew) {
    saver.change(loaded)
    void saver.flush().catch(() => {})
  }

  // Reading the workbook out of the editor is not free, so it waits for the
  // edits to pause; commands that are not edits (selecting, scrolling) never
  // ask for it.
  const read = () => {
    if (pending !== undefined) clearTimeout(pending)
    pending = undefined
    const current = snapshot()
    if (current) saver.change(current)
    reportUnsaved()
  }
  univerAPI.addEvent(univerAPI.Event.CommandExecuted, (command) => {
    if (command.type !== MUTATION) return
    if (command.id === SET_ARRAYS) arrays = command.params as UniverArrays
    if (command.id === MOVE_CELLS && kind === "xlsx") {
      const current = univerAPI.getActiveWorkbook()
      const move = current && cellMoveOf(current.save(), command.params)
      if (move) moves = withMove(moves, move)
    }
    if (pending !== undefined) clearTimeout(pending)
    pending = setTimeout(read, SNAPSHOT_DELAY_MS)
    reportUnsaved()
  })
  univerAPI.addEvent(univerAPI.Event.SheetEditChanging, () => {
    typing = true
    reportUnsaved()
  })
  univerAPI.addEvent(univerAPI.Event.SheetEditEnded, () => {
    typing = false
    reportUnsaved()
  })
  const save = () => {
    if (pending !== undefined) read()
    return saver.flush()
  }
  // The frame is about to go away: what is still being typed in a cell counts.
  let tellView: (() => void) | undefined
  const saveAll = () => {
    tellView?.()
    const asked = performance.now()
    const current = univerAPI.getActiveWorkbook()
    const calculated = (timeout: number) =>
      univerAPI
        .getFormula()
        .onCalculationResultApplied(timeout)
        .then(
          () => true,
          () => false,
        )
    return saveUntilNothingLeft({
      async save() {
        // Ending an edit goes on to the next cell, as Enter does.
        const edited = current?.isCellEditing()
          ? current.getActiveCell()
          : undefined
        await current?.endEditingAsync(true)
        edited?.activate()
        // A formula just typed has no result yet.
        const complete =
          pending === undefined || (await calculated(CALCULATION_TIMEOUT_MS))
        await save()
        if (!complete) await calculated(LATE_CALCULATION_TIMEOUT_MS)
      },
      // Once the user has the sheet back, a cell being typed in is left alone:
      // what comes now is saved as any edit is.
      isEdited: () =>
        performance.now() - asked < HOST_WAIT_MS &&
        (pending !== undefined || current?.isCellEditing() === true),
    })
  }
  window.addEventListener("message", (event) =>
    handleFlushMessage(event, window.parent, saveAll),
  )
  announceFlushable(window.parent)
  const flush = () => void save().catch(() => {})
  window.addEventListener("pagehide", flush)
  window.addEventListener("blur", flush)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush()
  })
  window.rocky.on("theme", (next) => {
    univerAPI.toggleDarkMode(next.theme === "dark")
    document.documentElement.dataset.theme = next.theme
    setLinkColors(next)
  })
  whenSheetShows(univerAPI, async () => {
    // A view that cannot be gone to is no reason to say anything.
    if (view !== undefined) await restoreView(univerAPI, view).catch(() => {})
    tellView = reportView(univerAPI, window.parent)
    // The last link followed here, before the sheet was there too.
    window.rocky.on("place", ({ place }) => {
      complaint.replaceChildren()
      const problem = goTo(univerAPI, place, "first")
      if (problem) say(problem)
    })
  })
}

// The browser refuses the page the clipboard, so nothing was copied. Without it,
// Univer copies as pages did before, which is allowed.
Object.defineProperty(navigator, "clipboard", { value: undefined })

sayLoading(root)
waitForUserToFocus(window)

window.rocky.on("init", ({ context, theme, linkColors, view }) => {
  document.documentElement.dataset.theme = theme
  if (context.kind === "export") {
    serveTables(window.parent)
    return
  }
  if (context.kind !== "file") {
    fail("Open a .xlsx or .csv file to edit.")
    return
  }
  const kind = kindOf(context.path)
  if (!kind) {
    fail("Only .xlsx and .csv files can be edited here.")
    return
  }
  start(context.path, kind, { theme, linkColors }, view).catch(
    (cause: unknown) => fail(describe(cause)),
  )
})
