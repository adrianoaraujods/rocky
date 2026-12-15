import "@univerjs/preset-sheets-core/lib/index.css"
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core"
import sheetsCoreEnUS from "@univerjs/preset-sheets-core/locales/en-US"
import { LocaleType, createUniver, mergeLocales } from "@univerjs/presets"

import {
  type FileKind,
  WARNINGS,
  kindOf,
  openWorkbook,
  saveWorkbook,
} from "./file.ts"
import { createSaver } from "./saver.ts"
import { fromUniver, toUniver } from "./univer-data.ts"
import { type Workbook, workbookKey } from "./workbook.ts"
import "./frame.css"

/** How long after the last edit a workbook is read from the editor, and again before it is written. */
const SNAPSHOT_DELAY_MS = 300
const SAVE_DELAY_MS = 300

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

function fail(message: string) {
  root.replaceChildren(notice(message, "alert", false))
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

async function start(path: string, kind: FileKind, dark: boolean) {
  const { workbook, isNew } = await openWorkbook(window.rocky.vault, path, kind)
  const name = path.slice(path.lastIndexOf("/") + 1)

  const banner = document.createElement("div")
  banner.dataset.banner = ""
  banner.append(notice(WARNINGS[kind], "status", true))
  const editor = document.createElement("div")
  editor.dataset.editor = ""
  root.replaceChildren(banner, editor)

  const { univerAPI } = createUniver({
    locale: LocaleType.EN_US,
    locales: { [LocaleType.EN_US]: mergeLocales(sheetsCoreEnUS) },
    darkMode: dark,
    // No worker: the frame's policy allows none, so formulas run on the page.
    presets: [UniverSheetsCorePreset({ container: editor })],
  })
  univerAPI.createWorkbook(toUniver(workbook, name))

  const snapshot = (): Workbook | undefined => {
    const current = univerAPI.getActiveWorkbook()
    return current ? fromUniver(current.save()) : undefined
  }
  const saver = createSaver<Workbook>({
    key: workbookKey,
    write: (document) => saveWorkbook(window.rocky.vault, path, kind, document),
    onError(error) {
      banner.querySelector("[data-notice=alert]")?.remove()
      if (error) {
        banner.prepend(
          notice(
            `The file could not be saved: ${error.message}`,
            "alert",
            false,
          ),
        )
      }
    },
    delayMs: SAVE_DELAY_MS,
  })
  // The workbook as loaded is what is on disk; only a change from it saves.
  const loaded = snapshot()
  if (loaded) saver.change(loaded)
  // A file made empty by Rocky gets its first valid content at once.
  if (isNew) {
    saveWorkbook(window.rocky.vault, path, kind, workbook).catch(
      (cause: unknown) =>
        banner.prepend(
          notice(
            `The file could not be saved: ${describe(cause)}`,
            "alert",
            false,
          ),
        ),
    )
  }

  // Reading the workbook out of the editor is not free, so it waits for the
  // edits to pause; commands that are not edits (selecting, scrolling) never
  // ask for it.
  let pending: ReturnType<typeof setTimeout> | undefined
  const read = () => {
    if (pending !== undefined) clearTimeout(pending)
    pending = undefined
    const current = snapshot()
    if (current) saver.change(current)
  }
  univerAPI.addEvent(univerAPI.Event.CommandExecuted, (command) => {
    if (command.type !== MUTATION) return
    if (pending !== undefined) clearTimeout(pending)
    pending = setTimeout(read, SNAPSHOT_DELAY_MS)
  })
  const flush = () => {
    if (pending !== undefined) read()
    void saver.flush()
  }
  window.addEventListener("pagehide", flush)
  window.addEventListener("blur", flush)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush()
  })
  window.rocky.on("theme", ({ theme }) => {
    univerAPI.toggleDarkMode(theme === "dark")
    document.documentElement.dataset.theme = theme
  })
}

window.rocky.on("init", ({ context, theme }) => {
  document.documentElement.dataset.theme = theme
  if (context.kind !== "file") {
    fail("Open a .xlsx or .csv file to edit.")
    return
  }
  const kind = kindOf(context.path)
  if (!kind) {
    fail("Only .xlsx and .csv files can be edited here.")
    return
  }
  start(context.path, kind, theme === "dark").catch((cause: unknown) =>
    fail(describe(cause)),
  )
})
