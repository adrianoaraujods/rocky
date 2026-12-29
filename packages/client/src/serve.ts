/**
 * The Worker transport, worker side: owns `rocky-core` (as `rocky-wasm`) and
 * the open vault, and answers `createWorkerClient`'s calls. Runs in the Web
 * Worker (see `worker.ts`), or on a `MessagePort` in tests.
 */
import type * as Wasm from "../wasm/rocky_wasm.js"
import { exportVaultZip } from "./export.ts"
import type { Method, Port, Request, Response } from "./protocol.ts"
import type { StorageBackend } from "./storage.ts"
import type { TreeChanges } from "./tree.ts"
import {
  ClientError,
  type ClientErrorCode,
  type VaultRef,
  type WorkspaceSettings,
} from "./types.ts"

type WasmExports = Pick<
  typeof Wasm,
  "Vault" | "readProperties" | "writeProperties"
>

export type ServeOptions = {
  /** Loads `rocky-wasm`; runs once, on the first call that needs it. */
  load: () => Promise<WasmExports>
  /** The storage behind `vault`. Throws a `ClientError` to refuse it. */
  openStorage: (vault: VaultRef) => Promise<StorageBackend>
  /** The vaults opened recently, most recent first; none when absent. */
  recentVaults?: () => Promise<VaultRef[]>
  removeRecentVault?: (vault: VaultRef) => Promise<void>
  /**
   * Called with each vault once it opens, to list it as recent and to have
   * `lastVault` give it.
   */
  rememberVault?: (vault: VaultRef) => Promise<void>
  /** The vault to start in; none when absent. */
  lastVault?: () => Promise<VaultRef | null>
}

const CODES: ReadonlySet<string> = new Set<ClientErrorCode>([
  "NoVault",
  "NotFound",
  "NotANote",
  "InvalidPath",
  "InvalidProperties",
  "Storage",
  "InvalidName",
  "AlreadyExists",
  "DuplicateName",
  "UnknownNoteType",
  "LinksNotUpdated",
  "PermissionDenied",
])

/**
 * How long the watcher waits after a sweep for external changes (issue #60)
 * that took `sweep` ms: a second, or longer when sweeps are slow, so watching a
 * big vault never keeps calls waiting. As `sweep_pause` in rocky-core.
 */
const pauseAfter = (sweep: number): number =>
  Math.min(Math.max(sweep * 10, 1000), 30_000)

/**
 * The calls that do not depend on what the notes say, so they are answered
 * while the notes of a vault just opened are still being read.
 */
const EARLY: ReadonlySet<Method> = new Set<Method>([
  "tree",
  "readNote",
  "readFile",
  "writeNote",
  "writeFile",
  "writeFileBytes",
  "createNote",
  "createFile",
  "createFolder",
  "readSettings",
  "hasSettings",
  "listSnippets",
  "listPlugins",
  "readPluginFile",
  "readLayout",
  "writeLayout",
  "readProperties",
  "writeProperties",
  "exportVault",
  "recentVaults",
  "removeRecentVault",
  "lastVault",
])

/**
 * The calls that have to wait and leave the vault's files alone, so that the
 * calls above may go ahead of them. None goes ahead of any other call that
 * waits, such as a rename: a file read or saved after it is the one it left.
 */
const LEAVES_FILES: ReadonlySet<Method> = new Set<Method>([
  "resolveLink",
  "resolveParent",
  "linkTarget",
  "noteHeadings",
  "listNotes",
  "search",
  "pendingText",
  "contentHash",
  "setText",
  "clearText",
  "backlinks",
  "sheetBacklinks",
  "unreadSpreadsheets",
  "unreadable",
  "usedBy",
  "dependents",
  "trashed",
  "renameRewrites",
  "moveRewrites",
  "drawingConversion",
])

/**
 * Answers client calls arriving on `port`, one at a time (the vault never sees
 * overlapping calls) and in order, except that those needing what the notes
 * say wait until a vault just opened has read them, and others go ahead.
 */
export function serveVault(port: Port, options: ServeOptions): void {
  let wasm: Promise<WasmExports> | undefined
  const loaded = (): Promise<WasmExports> => (wasm ??= options.load())
  let vault: Wasm.Vault | undefined
  /** The storage behind the open vault, kept for exporting it. */
  let storage: StorageBackend | undefined
  let queue: Promise<unknown> = Promise.resolve()
  let watching = false
  /** Whether the open vault has read its notes. */
  let indexed = true
  /** Calls to answer once it has, in order. */
  let waiting: Request[] = []
  /** Whether calls failed because the notes could not be read. */
  let failedCalls = false

  const open = (): Wasm.Vault => {
    if (!vault) throw new ClientError("NoVault", "No vault is open")
    return vault
  }

  // The watcher's sweep (issue #60): while a vault is open, reconcile its
  // index with storage now and then, and post what changed outside Rocky as
  // an event. The sweep joins the same queue as the calls, so the vault
  // never sees overlapping calls, and does so again for each of its steps: a
  // call waits for one step at most, never for the seconds a sweep of a large
  // vault takes. One that fails (a storage hiccup, a vault being replaced) is
  // simply skipped — the next one reconciles.
  //
  // The first sweep of a vault reads its notes, and starts at once.
  let nextSweep: ReturnType<typeof setTimeout> | undefined
  const sweepAfter = (pause: number): void => {
    clearTimeout(nextSweep)
    nextSweep = setTimeout(() => sweep(0), pause)
  }
  /** Queues the sweep's next step; those before it took `busy` ms. */
  const sweep = (busy: number): void => {
    watching = true
    clearTimeout(nextSweep)
    queue = queue.then(async () => {
      const swept = vault
      const started = performance.now()
      let done = true
      let failure: unknown
      try {
        const step = await swept?.sweepStep()
        done = step?.done ?? true
        // Whoever was told that the notes could not be read asks again.
        const retry = done && failedCalls
        if (retry) failedCalls = false
        const delta =
          step?.delta ??
          (retry ? { added: [], removed: [], changed: [] } : undefined)
        if (delta) port.postMessage({ event: "vaultChanged", delta })
      } catch (error) {
        // Skipped; the next sweep catches up.
        failure = error
      }
      const taken = busy + performance.now() - started
      if (!done) return sweep(taken)
      const first = !indexed
      if (failure === undefined) indexed = true
      for (const request of waiting.splice(0)) {
        if (request.method === "openVault") {
          await answer(request)
          failure = undefined
        } else if (failure !== undefined && !EARLY.has(request.method)) {
          // Without its notes read, the vault cannot answer.
          failedCalls = true
          await answer(request, failure)
        } else if (mustWait(request)) waiting.push(request)
        else await answer(request)
      }
      // Another vault was opened meanwhile.
      if (!indexed && failure === undefined) return sweep(0)
      watching = false
      // Only now, so that slow sweeps never pile up in the queue.
      sweepAfter(pauseAfter(first && indexed ? 0 : taken))
    })
  }

  const handle = async (request: Request): Promise<unknown> => {
    switch (request.method) {
      case "openVault": {
        const { Vault } = await loaded()
        const backend = await options.openStorage(...request.args)
        storage = backend
        const opened = await Vault.open(backend)
        vault?.free()
        vault = opened
        indexed = false
        // A vault that can't be remembered still opens; the app says so.
        return options
          .rememberVault?.(...request.args)
          .then(() => undefined, String)
      }
      case "tree":
        return open().tree(...request.args) as TreeChanges
      case "readNote":
        return open().readNote(...request.args)
      case "writeNote":
        return open().writeNote(...request.args)
      case "writeFile":
        return open().writeFile(...request.args)
      case "writeFileBytes":
        return open().writeFileBytes(...request.args)
      case "createNote":
        return open().createNote(...request.args)
      case "createFile":
        return open().createFile(...request.args)
      case "createFolder":
        return open().createFolder(...request.args)
      case "rename":
        return open().rename(...request.args)
      case "moveTo":
        return open().moveTo(...request.args)
      case "createChildNote":
        return open().createChildNote(...request.args)
      case "drawingConversion":
        return open().drawingConversion(...request.args)
      case "convertDrawing":
        return open().convertDrawing(...request.args)
      case "readSettings":
        return open().settings() as WorkspaceSettings
      case "hasSettings":
        return open().hasSettings()
      case "writeSettings":
        return open().writeSettings(...request.args)
      case "listSnippets":
        return open().listSnippets()
      case "listPlugins":
        return open().listPlugins()
      case "readPluginFile":
        return open().readPluginFile(...request.args)
      case "readLayout":
        return open().readLayout()
      case "writeLayout":
        return open().writeLayout(...request.args)
      case "readProperties":
        return (await loaded()).readProperties(...request.args)
      case "writeProperties":
        return (await loaded()).writeProperties(...request.args)
      case "trash":
        return open().trash(...request.args)
      case "removeClone":
        return open().removeClone(...request.args)
      case "trashed":
        return open().trashed()
      case "restore":
        return open().restore(...request.args)
      case "resolveLink":
        return open().resolveLink(...request.args)
      case "resolveParent":
        return open().resolveParent(...request.args)
      case "linkTarget":
        return open().linkTarget(...request.args)
      case "noteHeadings":
        return open().noteHeadings(...request.args)
      case "listNotes":
        return open().listNotes()
      case "search":
        return open().search(...request.args)
      case "pendingText":
        return open().pendingText(...request.args)
      case "contentHash":
        return (await open().contentHash(...request.args)) ?? null
      case "setText":
        return open().setText(...request.args)
      case "clearText":
        return open().clearText(...request.args)
      case "backlinks":
        return open().backlinks(...request.args)
      case "sheetBacklinks":
        return open().sheetBacklinks(...request.args)
      case "unreadSpreadsheets":
        return open().unreadSpreadsheets()
      case "unreadable":
        return open().unreadable()
      case "usedBy":
        return open().usedBy(...request.args)
      case "dependents":
        return open().dependents(...request.args)
      case "readFile": {
        // The wasm read answers `undefined` for a path that is not in the
        // index; the client resolves it to `null`, as everywhere else.
        const bytes = await open().readFile(...request.args)
        return bytes ?? null
      }
      case "renameRewrites":
        return open().renameRewrites(...request.args)
      case "moveRewrites":
        return open().moveRewrites(...request.args)
      case "applyLinkRewrites":
        return open().applyLinkRewrites(...request.args)
      case "recentVaults":
        return (await options.recentVaults?.()) ?? []
      case "removeRecentVault":
        return options.removeRecentVault?.(...request.args)
      case "lastVault":
        return (await options.lastVault?.()) ?? null
      case "exportVault": {
        if (!vault || !storage)
          throw new ClientError("NoVault", "No vault is open")
        return exportVaultZip(storage)
      }
    }
  }

  /** Answers `request`, or fails it with `failure` when there is one. */
  const answer = async (request: Request, failure?: unknown): Promise<void> => {
    let response: Response
    try {
      if (failure !== undefined) throw failure
      response = { id: request.id, ok: true, value: await handle(request) }
    } catch (error) {
      response = { id: request.id, ok: false, error: describe(error) }
    }
    port.postMessage(response)
  }

  const mustWait = ({ method }: Request): boolean => {
    if (indexed) return false
    // Those waiting are for the vault that is open now.
    if (method === "openVault") return waiting.length > 0
    return (
      !EARLY.has(method) ||
      waiting.some((request) => !LEAVES_FILES.has(request.method))
    )
  }

  port.addEventListener("message", (event: MessageEvent<Request>) => {
    const request = event.data
    queue = queue.then(async () => {
      if (mustWait(request)) {
        waiting.push(request)
        return
      }
      await answer(request)
      // Only after the answer, so the tree is not kept waiting.
      if (request.method === "openVault" && !indexed && !watching) sweep(0)
    })
  })
  port.start?.()
}

function describe(error: unknown): {
  code: ClientErrorCode
  message: string
} {
  if (error instanceof ClientError)
    return { code: error.code, message: error.message }
  if (error instanceof Error)
    return {
      // rocky-wasm names its errors after rocky_core::Error's variants.
      code: CODES.has(error.name) ? (error.name as ClientErrorCode) : "Unknown",
      message: error.message,
    }
  return { code: "Unknown", message: String(error) }
}
