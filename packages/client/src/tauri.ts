/**
 * The Tauri commands transport: `rocky-core` runs natively in the Tauri
 * shell (ADR-0016) and answers these commands
 * (`apps/tauri/src-tauri/src/vault.rs`; keep the two in step). Vaults are
 * folders on the device.
 */
import { Channel, invoke as tauriInvoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"

import { toBase64 } from "./base64.ts"
import { htmlOf, type PagePrinter } from "./page-printer.ts"
import { treeReader } from "./tree.ts"
import {
  type Client,
  ClientError,
  type ClientErrorCode,
  FileChangedError,
  type ScriptQuestion,
  type TemplateScriptHost,
  type TerminalHost,
  type TerminalListener,
  type TerminalSession,
  type VaultDelta,
  type VaultRef,
} from "./types.ts"
import { keepRowsWhole, keepText, markLinks } from "./webkit-page.ts"

/** Calls a shell command; Tauri's `invoke` by default. */
export type Invoke = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>

const CODES: ReadonlySet<string> = new Set<ClientErrorCode>([
  "NoVault",
  "NotFound",
  "NotANote",
  "InvalidPath",
  "InvalidProperties",
  "InvalidWord",
  "Storage",
  "InvalidName",
  "AlreadyExists",
  "DuplicateName",
  "UnknownNoteType",
  "InvalidTemplate",
  "LinksNotUpdated",
  // The shell's folder picker refuses when the user did not grant all-files
  // access (Android 11+); the code exists on every client (web.ts throws it).
  "PermissionDenied",
  "Changed",
])

export function createTauriClient(invoke: Invoke = tauriInvoke): Client {
  let disposed = false
  const unsubscribes = new Set<() => void>()

  async function call<T>(
    command: string,
    args?: Record<string, unknown>,
  ): Promise<T> {
    if (disposed) throw new ClientError("Unknown", "The client was disposed")
    try {
      return await invoke<T>(command, args)
    } catch (error) {
      throw toClientError(error)
    }
  }

  return {
    openVault: (vault) => call("open_vault", { vault }),
    tree: treeReader((since) => call("vault_tree", { since })),
    readNote: (path) => call("read_note", { path }),
    writeNote: (path, text, base) => call("write_note", { path, text, base }),
    writeFile: (path, text, base) => call("write_file", { path, text, base }),
    createNote: (folder, name, documentType) =>
      call("create_note", { folder, name, documentType }),
    writeFileBytes: (path, bytes, base) =>
      call("write_file_bytes", {
        path,
        bytes: toBase64(bytes),
        base: base && toBase64(base),
      }),
    createFile: (folder, name, text) =>
      call("create_file", { folder, name, text }),
    copyFile: (path) => call("copy_file", { path }),
    checkFromTemplate: (template, place, name) =>
      call("check_from_template", { template, place, name }),
    createFromTemplate: (template, folder, name, now, values) =>
      call("create_from_template", { template, folder, name, now, values }),
    insertTemplate: (template, note, now, values) =>
      call("insert_template", { template, note, now, values }),
    createFolder: (folder, name) => call("create_folder", { folder, name }),
    rename: (path, name) => call("rename", { path, name }),
    moveTo: (path, folder) => call("move_to", { path, folder }),
    newNoteTemplate: (place, documentType) =>
      call("new_note_template", { place, documentType }),
    folderSettings: (folder) => call("folder_settings", { folder }),
    changeFolderSettings: (folder, changes) =>
      call("change_folder_settings", { folder, changes }),
    createChildNote: (parent, name, template, now, values) =>
      call("create_child_note", { parent, name, template, now, values }),
    drawingConversion: (path, drawing) =>
      call("drawing_conversion", { path, drawing }),
    convertDrawing: (path, hash, drawing) =>
      call("convert_drawing", { path, hash, drawing }),
    readSettings: () => call("read_settings"),
    hasSettings: () => call("has_settings"),
    writeSettings: (settings) => call("write_settings", { settings }),
    listSnippets: () => call("list_snippets"),
    listPlugins: () => call("list_plugins"),
    readPluginFile: (id, path) => call("read_plugin_file", { id, path }),
    readLayout: () => call("read_layout"),
    writeLayout: (layout) => call("write_layout", { layout }),
    readProperties: (text, documentType) =>
      call("read_properties", { text, documentType }),
    writeProperties: (text, properties, documentType) =>
      call("write_properties", { text, properties, documentType }),
    trash: (path) => call("trash", { path }),
    addClone: (path, place) => call("add_clone", { path, place }),
    removeClone: (path, parent) => call("remove_clone", { path, parent }),
    trashed: () => call("trashed"),
    restore: (path) => call("restore", { path }),
    resolveLink: (from, target) => call("resolve_link", { from, target }),
    linkTarget: (from, path) => call("link_target", { from, path }),
    noteHeadings: (path) => call("note_headings", { path }),
    listNotes: () => call("list_notes"),
    listProperties: () => call("list_properties"),
    propertyTypes: () => call("property_types"),
    setPropertyType: (key, type) => call("set_property_type", { key, type }),
    setPropertyHidden: (key, hidden) =>
      call("set_property_hidden", { key, hidden }),
    readDictionary: () => call("read_dictionary"),
    addWord: (word) => call("add_word", { word }),
    removeWord: (word) => call("remove_word", { word }),
    search: (query) => call("search", { query }),
    pendingText: (documentType) => call("pending_text", { documentType }),
    contentHash: (path) => call("content_hash", { path }),
    setText: (path, pages, hash) => call("set_text", { path, pages, hash }),
    clearText: (documentType) => call("clear_text", { documentType }),
    backlinks: (path) => call("backlinks", { path }),
    sheetBacklinks: (path) => call("sheet_backlinks", { path }),
    unreadLinks: () => call("unread_links"),
    unreadable: () => call("unreadable"),
    usedBy: (path) => call("used_by", { path }),
    dependents: (path) => call("dependents", { path }),
    readFile: async (path) => {
      // The shell sends bytes as an `ArrayBuffer` (its `tauri::ipc::Response`,
      // as `system_font_family` does), and reports a path that is not in the
      // index as its `NotFound` error; this resolves that to `null`, as every
      // other transport's missing file does.
      try {
        return new Uint8Array(await call<ArrayBuffer>("read_file", { path }))
      } catch (error) {
        if (error instanceof ClientError && error.code === "NotFound")
          return null
        throw error
      }
    },
    openFile: (path) => call("open_file", { path }),
    showInExplorer: (path) => call("show_in_explorer", { path }),
    renameRewrites: (path, name) => call("rename_rewrites", { path, name }),
    moveRewrites: (path, folder) => call("move_rewrites", { path, folder }),
    applyLinkRewrites: (rewrites) => call("apply_link_rewrites", { rewrites }),
    recentVaults: () => call("recent_vaults"),
    removeRecentVault: (vault) => call("remove_recent_vault", { vault }),
    lastVault: () => call("last_vault"),
    watchVault(onDelta) {
      // The shell watches the vault's folder and emits `vault-changed`
      // with each index delta (issue #60); this listens for them.
      let stopped = false
      let unlisten: (() => void) | undefined
      void listen<VaultDelta>("vault-changed", (event) => {
        if (!stopped) onDelta(event.payload)
      }).then((fn) => {
        if (stopped) fn()
        else unlisten = fn
      })
      const unsubscribe = () => {
        stopped = true
        unlisten?.()
        unsubscribes.delete(unsubscribe)
      }
      unsubscribes.add(unsubscribe)
      return unsubscribe
    },
    dispose() {
      disposed = true
      for (const unsubscribe of unsubscribes) unsubscribe()
      unsubscribes.clear()
    },
  }
}

/**
 * What a terminal's events arrive on: Tauri's `Channel`. Output comes as an
 * `ArrayBuffer`, the end of the shell as `{ exit: code | null }`.
 */
export type TerminalEventChannel = {
  onmessage: (message: ArrayBuffer | { exit: number | null }) => void
}

/**
 * Terminals (issue #99): the desktop shell runs a shell in a pseudo-terminal
 * (`apps/tauri/src-tauri/src/terminal.rs`; keep the two in step).
 */
export function createTauriTerminals(
  invoke: Invoke = tauriInvoke,
  createChannel: () => TerminalEventChannel = () =>
    new Channel<ArrayBuffer | { exit: number | null }>(),
): TerminalHost {
  const call = async <T>(
    command: string,
    args: Record<string, unknown>,
  ): Promise<T> => {
    try {
      return await invoke<T>(command, args)
    } catch (error) {
      throw toClientError(error)
    }
  }
  /** The channel for a terminal's events, and the bytes that came on it. */
  function hear({ onData, onExit }: TerminalListener) {
    const events = createChannel()
    let received = 0
    let waiting: { bytes: number; done: () => void } | undefined
    // Set before the call: the shell's first output can beat its reply.
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    events.onmessage = (message) => {
      if (!(message instanceof ArrayBuffer)) {
        onExit(message.exit)
        return
      }
      received += message.byteLength
      onData(new Uint8Array(message))
      if (waiting && received >= waiting.bytes) waiting.done()
    }
    /** Resolves once `bytes` came in all. */
    const caughtUp = (bytes: number) =>
      new Promise<void>((done) => {
        if (received >= bytes) done()
        else waiting = { bytes, done }
      })
    return { events, caughtUp }
  }
  function session(
    id: number,
    caughtUp: (bytes: number) => Promise<void>,
  ): TerminalSession {
    return {
      id,
      write: (data) => call("terminal_write", { id, data }),
      resize: (width, height) =>
        call("terminal_resize", { id, cols: width, rows: height }),
      release: async () =>
        caughtUp(await call<number>("terminal_release", { id })),
      close: () => call("terminal_close", { id }),
    }
  }
  return {
    async open({ cwd = "", cols, rows, ...listener }) {
      const { events, caughtUp } = hear(listener)
      const args = { cwd, cols, rows, events }
      return session(await call<number>("terminal_open", args), caughtUp)
    },
    async take(id, listener) {
      const { events, caughtUp } = hear(listener)
      await call("terminal_take", { id, events })
      return session(id, caughtUp)
    },
  }
}

/** What the shell tells of a script that runs: `Told` in
 * `template_scripts/api.rs`. */
type ScriptEvent =
  | ({ event: "asked"; id: number } & ScriptQuestion)
  | { event: "withdrawn"; id: number }

/** Where those are heard: a Tauri `Channel`, or a test's own. */
export type ScriptEventChannel = {
  onmessage: (message: ScriptEvent) => void
}

/** Runs the scripts of templates in the shell (`template_scripts.rs`). */
export function createTauriTemplateScripts(
  invoke: Invoke = tauriInvoke,
  createChannel: () => ScriptEventChannel = () => new Channel<ScriptEvent>(),
): TemplateScriptHost {
  async function call<T>(
    command: string,
    args?: Record<string, unknown>,
  ): Promise<T> {
    try {
      return await invoke<T>(command, args)
    } catch (error) {
      throw toClientError(error)
    }
  }
  // A page loaded anew must not take the number of a run from before.
  let last = Date.now()
  return {
    commands: () => call("script_commands"),
    setCommands: (commands) => call("set_script_commands", { commands }),
    run(script, input, onQuestion) {
      const run = ++last
      const events = createChannel()
      let shown: { id: number; gone: AbortController } | undefined
      // oxlint-disable-next-line unicorn/prefer-add-event-listener
      events.onmessage = (message) => {
        if (message.event === "withdrawn") {
          if (shown?.id === message.id) shown.gone.abort()
          return
        }
        const { event: _, id: question, ...asked } = message
        const gone = new AbortController()
        shown = { id: question, gone }
        const answer = (text: string) =>
          call<void>("answer_template_script", { run, question, answer: text })
        onQuestion(asked, answer, gone.signal)
      }
      return {
        outcome: call("run_template_script", { run, script, input, events }),
        cancel: () => call("cancel_template_script", { run }),
      }
    },
    approve: (approval) => call("approve_template_script", { approval }),
  }
}

/**
 * Asks the user for a folder to open as a vault, with the system dialog;
 * undefined when they cancel.
 */
export async function pickFolderVault(
  invoke: Invoke = tauriInvoke,
): Promise<VaultRef | undefined> {
  try {
    return (await invoke<VaultRef | null>("pick_vault_folder")) ?? undefined
  } catch (error) {
    throw toClientError(error)
  }
}

/** The shell rejects with `{ code, message, text? }` (`CommandError`). */
function toClientError(error: unknown): ClientError {
  if (typeof error === "object" && error !== null && "message" in error) {
    const { code, message, text } = error as {
      code?: unknown
      message: unknown
      text?: unknown
    }
    if (code === "Changed" && typeof text === "string")
      return new FileChangedError(text)
    return new ClientError(
      typeof code === "string" && CODES.has(code)
        ? (code as ClientErrorCode)
        : "Unknown",
      String(message),
    )
  }
  return new ClientError("Unknown", String(error))
}

/** Desktop-only access to files selected through the native dialog. */
export function createTauriSelectedFiles(
  invoke: Invoke = tauriInvoke,
): import("./selected-files.ts").SelectedFilesHost {
  const writes = new Map<string, Promise<void>>()
  return {
    pick: () => invoke("pick_file"),
    read: async (id) =>
      new Uint8Array(await invoke<ArrayBuffer>("read_selected_file", { id })),
    write: (id, bytes) => {
      const data = Array.from(bytes)
      const previous = writes.get(id) ?? Promise.resolve()
      const next = previous
        .catch(() => {})
        .then(() => invoke<void>("write_selected_file", { id, bytes: data }))
      writes.set(id, next)
      void next
        .finally(() => {
          if (writes.get(id) === next) writes.delete(id)
        })
        .catch(() => {})
      return next
    },
    open: (id) => invoke("open_selected_file", { id }),
    saveAs: (name, bytes) =>
      invoke("save_file_as", { name, bytes: toBase64(bytes) }),
  }
}

/**
 * The printer of the desktop app, by the system it is on: WebKitGTK prints
 * without a dialog, and WebView2 has one. WKWebView prints only a window's own
 * page, so there is none on macOS.
 */
export function createTauriPagePrinter(
  invoke: Invoke = tauriInvoke,
  { userAgent }: Pick<Navigator, "userAgent"> = navigator,
): PagePrinter | undefined {
  if (/android/i.test(userAgent)) return undefined
  if (/windows/i.test(userAgent)) return "dialog"
  if (!/linux/i.test(userAgent)) return undefined
  return async (page) => {
    keepText(page)
    await keepRowsWhole(page)
    const links = markLinks(page)
    return new Uint8Array(
      await invoke<ArrayBuffer>("print_page", { html: htmlOf(page), links }),
    )
  }
}
