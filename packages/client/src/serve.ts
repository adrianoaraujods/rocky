/**
 * The Worker transport, worker side: owns `rocky-core` (as `rocky-wasm`) and
 * the open vault, and answers `createWorkerClient`'s calls. Runs in the Web
 * Worker (see `worker.ts`), or on a `MessagePort` in tests.
 */
import type * as Wasm from "../wasm/rocky_wasm.js"
import { exportVaultZip } from "./export.ts"
import type { Port, Request, Response } from "./protocol.ts"
import type { StorageBackend } from "./storage.ts"
import {
  ClientError,
  type ClientErrorCode,
  type TreeNode,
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
  /** Called with each vault once it opens, to list it as recent. */
  rememberVault?: (vault: VaultRef) => Promise<void>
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
 * Answers client calls arriving on `port`, one at a time, in order (the
 * vault never sees overlapping calls).
 */
export function serveVault(port: Port, options: ServeOptions): void {
  let wasm: Promise<WasmExports> | undefined
  const loaded = (): Promise<WasmExports> => (wasm ??= options.load())
  let vault: Wasm.Vault | undefined
  /** The storage behind the open vault, kept for exporting it. */
  let storage: StorageBackend | undefined
  let queue: Promise<unknown> = Promise.resolve()
  let watching = false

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
  const startWatching = (): void => {
    if (watching) return
    watching = true
    const sweepAfter = (pause: number): void => {
      setTimeout(() => sweep(0), pause)
    }
    /** Queues the sweep's next step; those before it took `busy` ms. */
    const sweep = (busy: number): void => {
      queue = queue.then(async () => {
        const started = performance.now()
        let done = true
        try {
          const step = await vault?.sweepStep()
          done = step?.done ?? true
          if (step?.delta)
            port.postMessage({ event: "vaultChanged", delta: step.delta })
        } catch {
          // Skipped; the next sweep catches up.
        }
        const taken = busy + performance.now() - started
        // Only now, so that slow sweeps never pile up in the queue.
        if (done) sweepAfter(pauseAfter(taken))
        else sweep(taken)
      })
    }
    sweepAfter(pauseAfter(0))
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
        startWatching()
        // Forgetting a vault is no reason to fail opening it.
        await options.rememberVault?.(...request.args).catch(() => {})
        return undefined
      }
      case "tree":
        return open().tree() as TreeNode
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
      case "setText":
        return open().setText(...request.args)
      case "clearText":
        return open().clearText(...request.args)
      case "backlinks":
        return open().backlinks(...request.args)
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
      case "exportVault": {
        if (!vault || !storage)
          throw new ClientError("NoVault", "No vault is open")
        return exportVaultZip(storage)
      }
    }
  }

  port.addEventListener("message", (event: MessageEvent<Request>) => {
    const request = event.data
    queue = queue.then(async () => {
      let response: Response
      try {
        response = { id: request.id, ok: true, value: await handle(request) }
      } catch (error) {
        response = { id: request.id, ok: false, error: describe(error) }
      }
      port.postMessage(response)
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
