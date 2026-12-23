/**
 * The HTTP transport: `rocky-core` runs natively in Rocky's self-hosted
 * server (`apps/server`, ADR-0019), which answers each call at
 * `POST /api/vault/<method>` (`apps/server/src/api.rs`; keep the two in
 * step). The browser signs in once and its session cookie goes with every
 * call. The server has one vault, which `recentVaults` lists. Its watcher
 * streams index deltas to `watchVault` over `GET /api/vault/events`.
 */
import { toBase64 } from "./base64.ts"
import type { Calls, Method } from "./protocol.ts"
import {
  type Client,
  ClientError,
  type ClientErrorCode,
  type VaultDelta,
  type VaultRef,
} from "./types.ts"

export type HttpClientOptions = {
  /** Where the server's API is; `/api` of the page's own origin by default. */
  api?: string
  /** Runs when the server says the browser is not signed in (any more). */
  onSignedOut?: () => void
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
])

/** Whether a Rocky server served this page (it marks its `index.html`). */
export function servedByServer(): boolean {
  return document.querySelector('meta[name="rocky-server"]') !== null
}

/** Whether this browser is signed in to the server. */
export async function isSignedIn(api = "/api"): Promise<boolean> {
  const response = await fetch(`${api}/session`, {
    credentials: "same-origin",
  })
  if (!response.ok) throw await toClientError(response)
  return ((await response.json()) as { signedIn: boolean }).signedIn
}

/**
 * Signs in with the server's password. Fails with a `ClientError` whose
 * message says why, such as a wrong password.
 */
export async function signIn(password: string, api = "/api"): Promise<void> {
  const response = await fetch(`${api}/session`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  })
  if (!response.ok) throw await toClientError(response)
}

/** Ends this browser's session. */
export async function signOut(api = "/api"): Promise<void> {
  const response = await fetch(`${api}/session`, {
    method: "DELETE",
    credentials: "same-origin",
  })
  if (!response.ok) throw await toClientError(response)
}

/** Argument names of each call, as the server reads them. */
const ARGS: { [M in Method]: string[] } = {
  openVault: ["vault"],
  tree: [],
  readNote: ["path"],
  writeNote: ["path", "text"],
  writeFile: ["path", "text"],
  writeFileBytes: ["path", "bytes"],
  createNote: ["folder", "name", "documentType"],
  createFile: ["folder", "name", "text"],
  createFolder: ["folder", "name"],
  rename: ["path", "name"],
  moveTo: ["path", "folder"],
  trash: ["path"],
  removeClone: ["path", "parent"],
  trashed: [],
  restore: ["path"],
  createChildNote: ["parent", "name"],
  readSettings: [],
  hasSettings: [],
  writeSettings: ["settings"],
  listSnippets: [],
  listPlugins: [],
  readPluginFile: ["id", "path"],
  readLayout: [],
  writeLayout: ["layout"],
  readProperties: ["text", "markdown"],
  writeProperties: ["text", "properties", "markdown"],
  resolveLink: ["from", "target"],
  linkTarget: ["from", "path"],
  noteHeadings: ["path"],
  listNotes: [],
  search: ["query"],
  pendingText: ["documentType"],
  contentHash: ["path"],
  setText: ["path", "pages", "hash"],
  clearText: ["documentType"],
  backlinks: ["path"],
  usedBy: ["path"],
  dependents: ["path"],
  // Sent as raw bytes rather than read as JSON (see `sendBytes`).
  readFile: ["path"],
  renameRewrites: ["path", "name"],
  moveRewrites: ["path", "folder"],
  applyLinkRewrites: ["rewrites"],
  recentVaults: [],
  // The server's vault is its own file on the server; exporting it is not a
  // server call, so this client never sends one (and offers none).
  exportVault: [],
}

export function createHttpClient(options: HttpClientOptions = {}): Client {
  const api = options.api ?? "/api"
  let disposed = false
  // Calls run one at a time, in the order they were made, as on the other
  // transports: a save is never overtaken by the one after it.
  let queue: Promise<unknown> = Promise.resolve()
  const watchers = new Set<(delta: VaultDelta) => void>()
  let events: WebSocket | undefined

  function stopWatching(): void {
    events?.close()
    events = undefined
  }

  function startWatching(): void {
    if (disposed || events || watchers.size === 0) return
    const url = new URL(
      `${api.replace(/\/$/, "")}/vault/events`,
      window.location.href,
    )
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    const socket = new WebSocket(url)
    events = socket
    socket.addEventListener("message", (event) => {
      if (events !== socket || typeof event.data !== "string") return
      try {
        const delta = JSON.parse(event.data) as VaultDelta
        for (const watch of watchers) watch(delta)
      } catch {
        // A malformed event is no index delta; ignore it.
      }
    })
    socket.addEventListener("close", () => {
      if (events === socket) events = undefined
    })
  }

  async function send<M extends Method>(
    method: M,
    args: Calls[M]["args"],
  ): Promise<Calls[M]["result"]> {
    if (disposed) throw new ClientError("Unknown", "The client was disposed")
    const body = Object.fromEntries(
      ARGS[method].map((name, index) => {
        const value = args[index]
        // A file's bytes travel as base64 text in the JSON body.
        return [name, value instanceof Uint8Array ? toBase64(value) : value]
      }),
    )
    let response: Response
    try {
      response = await fetch(`${api}/vault/${method}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    } catch (cause) {
      throw new ClientError("Unknown", `The server is unreachable: ${cause}`)
    }
    if (response.status === 401) options.onSignedOut?.()
    if (!response.ok) throw await toClientError(response)
    return (await response.json()) as Calls[M]["result"]
  }

  function call<M extends Method>(
    method: M,
    ...args: Calls[M]["args"]
  ): Promise<Calls[M]["result"]> {
    const result = queue.then(() => send(method, args))
    queue = result.catch(() => {})
    return result
  }

  /**
   * Sends a call the server answers with raw bytes rather than JSON
   * (`readFile`): the body is read as an `ArrayBuffer`, and a 404 — a path
   * that is not in the index — resolves to `null`, as every other
   * transport's missing file does.
   */
  async function sendBytes(
    method: string,
    args: Record<string, string>,
  ): Promise<Uint8Array | null> {
    if (disposed) throw new ClientError("Unknown", "The client was disposed")
    let response: Response
    try {
      response = await fetch(`${api}/vault/${method}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(args),
      })
    } catch (cause) {
      throw new ClientError("Unknown", `The server is unreachable: ${cause}`)
    }
    if (response.status === 401) options.onSignedOut?.()
    if (response.status === 404) return null
    if (!response.ok) throw await toClientError(response)
    return new Uint8Array(await response.arrayBuffer())
  }

  return {
    openVault: (vault: VaultRef) => call("openVault", vault),
    tree: () => call("tree"),
    readNote: (path) => call("readNote", path),
    writeNote: (path, text) => call("writeNote", path, text),
    writeFile: (path, text) => call("writeFile", path, text),
    createNote: (folder, name, documentType) =>
      call("createNote", folder, name, documentType),
    writeFileBytes: (path, bytes) => call("writeFileBytes", path, bytes),
    createFile: (folder, name, text) => call("createFile", folder, name, text),
    createFolder: (folder, name) => call("createFolder", folder, name),
    rename: (path, name) => call("rename", path, name),
    moveTo: (path, folder) => call("moveTo", path, folder),
    trash: (path) => call("trash", path),
    removeClone: (path, parent) => call("removeClone", path, parent),
    trashed: () => call("trashed"),
    restore: (path) => call("restore", path),
    createChildNote: (parent, name) => call("createChildNote", parent, name),
    readSettings: () => call("readSettings"),
    hasSettings: () => call("hasSettings"),
    writeSettings: (settings) => call("writeSettings", settings),
    listSnippets: () => call("listSnippets"),
    listPlugins: () => call("listPlugins"),
    readPluginFile: (id, path) => call("readPluginFile", id, path),
    readLayout: () => call("readLayout"),
    writeLayout: (layout) => call("writeLayout", layout),
    readProperties: (text, markdown) => call("readProperties", text, markdown),
    writeProperties: (text, properties, markdown) =>
      call("writeProperties", text, properties, markdown),
    resolveLink: (from, target) => call("resolveLink", from, target),
    linkTarget: (from, path) => call("linkTarget", from, path),
    noteHeadings: (path) => call("noteHeadings", path),
    listNotes: () => call("listNotes"),
    search: (query) => call("search", query),
    pendingText: (documentType) => call("pendingText", documentType),
    contentHash: (path) => call("contentHash", path),
    setText: (path, pages, hash) => call("setText", path, pages, hash),
    clearText: (documentType) => call("clearText", documentType),
    backlinks: (path) => call("backlinks", path),
    usedBy: (path) => call("usedBy", path),
    dependents: (path) => call("dependents", path),
    readFile: (path) => {
      const result = queue.then(() => sendBytes("readFile", { path }))
      queue = result.catch(() => {})
      return result
    },
    renameRewrites: (path, name) => call("renameRewrites", path, name),
    moveRewrites: (path, folder) => call("moveRewrites", path, folder),
    applyLinkRewrites: (rewrites) => call("applyLinkRewrites", rewrites),
    recentVaults: () => call("recentVaults"),
    watchVault(onDelta) {
      if (disposed) return () => {}
      watchers.add(onDelta)
      startWatching()
      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        watchers.delete(onDelta)
        if (watchers.size === 0) stopWatching()
      }
    },
    dispose() {
      disposed = true
      watchers.clear()
      stopWatching()
    },
  }
}

/** The server fails with `{ code, message }`; anything else is `Unknown`. */
async function toClientError(response: Response): Promise<ClientError> {
  try {
    const { code, message } = (await response.json()) as {
      code?: unknown
      message?: unknown
    }
    if (typeof message === "string")
      return new ClientError(
        typeof code === "string" && CODES.has(code)
          ? (code as ClientErrorCode)
          : "Unknown",
        message,
      )
  } catch {
    // Not JSON: fall through.
  }
  return new ClientError(
    "Unknown",
    `The server answered ${response.status} ${response.statusText}`,
  )
}
