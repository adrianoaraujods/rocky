/**
 * The HTTP transport: `rocky-core` runs natively in Rocky's self-hosted
 * server (`apps/server`, ADR-0019), which answers each call at
 * `POST /api/vault/<method>` (`apps/server/src/api.rs`; keep the two in
 * step). The browser signs in once and its session cookie goes with every
 * call. The server has one vault, which `recentVaults` lists. Its watcher
 * streams index deltas to `watchVault` over `GET /api/vault/events`, a
 * connection that is opened again when it is lost (`vault-events.ts`).
 */
import { toBase64 } from "./base64.ts"
import type { Calls, Method } from "./protocol.ts"
import { treeReader } from "./tree.ts"
import {
  type Client,
  ClientError,
  type ClientErrorCode,
  type VaultDelta,
  type VaultRef,
} from "./types.ts"
import { vaultEvents } from "./vault-events.ts"

export type HttpClientOptions = {
  /** Where the server's API is; `/api` of the page's own origin by default. */
  api?: string
  /**
   * Runs when the server says the browser is not signed in (any more), unless
   * it was asked before the last `reconnect`.
   */
  onSignedOut?: () => void
}

export type HttpClient = Client & {
  /**
   * For right after signing in: opens the connection for the vault's changes
   * anew, and has all that may have been missed read again. What was asked
   * before says nothing about the new session.
   */
  reconnect(): void
}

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
  tree: ["since"],
  readNote: ["path"],
  writeNote: ["path", "text"],
  writeFile: ["path", "text"],
  writeFileBytes: ["path", "bytes"],
  createNote: ["folder", "name", "documentType"],
  createFile: ["folder", "name", "text"],
  copyFile: ["path"],
  createFromTemplate: ["template", "folder", "name", "now"],
  insertTemplate: ["template", "note", "now"],
  createFolder: ["folder", "name"],
  rename: ["path", "name"],
  moveTo: ["path", "folder"],
  trash: ["path"],
  addClone: ["path", "place"],
  removeClone: ["path", "parent"],
  trashed: [],
  restore: ["path"],
  newNoteTemplate: ["place", "documentType"],
  folderSettings: ["folder"],
  changeFolderSettings: ["folder", "changes"],
  createChildNote: ["parent", "name", "template", "now"],
  drawingConversion: ["path", "drawing"],
  convertDrawing: ["path", "hash", "drawing"],
  readSettings: [],
  hasSettings: [],
  writeSettings: ["settings"],
  listSnippets: [],
  listPlugins: [],
  readPluginFile: ["id", "path"],
  readLayout: [],
  writeLayout: ["layout"],
  readProperties: ["text", "documentType"],
  writeProperties: ["text", "properties", "documentType"],
  resolveLink: ["from", "target"],
  linkTarget: ["from", "path"],
  noteHeadings: ["path"],
  listNotes: [],
  listProperties: [],
  propertyTypes: [],
  setPropertyType: ["key", "type"],
  setPropertyHidden: ["key", "hidden"],
  readDictionary: [],
  addWord: ["word"],
  removeWord: ["word"],
  search: ["query"],
  pendingText: ["documentType"],
  contentHash: ["path"],
  setText: ["path", "pages", "hash"],
  clearText: ["documentType"],
  backlinks: ["path"],
  sheetBacklinks: ["path"],
  unreadLinks: [],
  unreadable: [],
  usedBy: ["path"],
  dependents: ["path"],
  // Sent as raw bytes rather than read as JSON (see `sendBytes`).
  readFile: ["path"],
  renameRewrites: ["path", "name"],
  moveRewrites: ["path", "folder"],
  applyLinkRewrites: ["rewrites"],
  recentVaults: [],
  // The server has one vault, so nothing is taken off the list, and the one to
  // start in is the one listed: this client never sends these.
  removeRecentVault: ["vault"],
  lastVault: [],
  // The server's vault is its own file on the server; exporting it is not a
  // server call, so this client never sends one (and offers none).
  exportVault: [],
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const api = options.api ?? "/api"
  let disposed = false
  // Calls run one at a time, in the order they were made, as on the other
  // transports: a save is never overtaken by the one after it.
  let queue: Promise<unknown> = Promise.resolve()
  const watchers = new Set<(delta: VaultDelta) => void>()
  const connectionWatchers = new Set<(connected: boolean) => void>()
  // The call under way, for as long as its answer can come.
  let underWay: AbortController | undefined
  // Counts the sign-ins: an answer is about the session it was asked in.
  let session = 0

  /** What to do with an answer about the session, unless a newer one began. */
  function inThisSession<T>(act: (answer: T) => void): (answer: T) => void {
    const asked = session
    return (answer) => {
      if (session === asked) act(answer)
    }
  }

  const events = vaultEvents({
    url() {
      const url = new URL(
        `${api.replace(/\/$/, "")}/vault/events`,
        window.location.href,
      )
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
      return url
    },
    onDelta(delta) {
      for (const watch of watchers) watch(delta)
    },
    onConnection(connected) {
      for (const watch of connectionWatchers) watch(connected)
    },
    onDead: () => underWay?.abort(),
    // A server that was started again does not know its sessions any more.
    onRefused() {
      isSignedIn(api).then(
        inThisSession((signedIn) => {
          if (!signedIn && watchers.size > 0) options.onSignedOut?.()
        }),
        () => {},
      )
    },
  })

  /**
   * After a call was refused: the session ended, unless another tab signed in
   * since the call was made. Then what the refusal kept back can go on.
   */
  function askAgain() {
    isSignedIn(api).then(
      inThisSession((signedIn) => {
        if (signedIn) events.reopen()
        else options.onSignedOut?.()
      }),
      inThisSession(() => options.onSignedOut?.()),
    )
  }

  /** The answer to `method`; fails as `Unreachable` when none comes. */
  async function post(method: string, body: unknown): Promise<Response> {
    if (disposed) throw new ClientError("Unknown", "The client was disposed")
    const ending = new AbortController()
    underWay = ending
    const refused = inThisSession(askAgain)
    try {
      const response = await fetch(`${api}/vault/${method}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: ending.signal,
      })
      // From a proxy in front of a server that is not there.
      if ([502, 503, 504].includes(response.status))
        throw new Error(`a proxy answered ${response.status}`)
      if (response.status === 401) refused(response)
      // Read here: the connection may still go before the end of it.
      return new Response(await response.arrayBuffer(), response)
    } catch (cause) {
      // One call may fail by itself, such as one a proxy finds too slow.
      isSignedIn(api).catch(inThisSession(() => events.lost()))
      throw new ClientError(
        "Unreachable",
        `The server is unreachable: ${cause}`,
      )
    }
  }

  async function send<M extends Method>(
    method: M,
    args: Calls[M]["args"],
  ): Promise<Calls[M]["result"]> {
    const body = Object.fromEntries(
      ARGS[method].map((name, index) => {
        const value = args[index]
        // A file's bytes travel as base64 text in the JSON body.
        return [name, value instanceof Uint8Array ? toBase64(value) : value]
      }),
    )
    const response = await post(method, body)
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
    const response = await post(method, args)
    if (response.status === 404) return null
    if (!response.ok) throw await toClientError(response)
    return new Uint8Array(await response.arrayBuffer())
  }

  return {
    async openVault(vault: VaultRef) {
      await call("openVault", vault)
      // What is read from now on is then kept up to date.
      if (watchers.size > 0) await events.settled()
    },
    tree: treeReader((since) => call("tree", since)),
    readNote: (path) => call("readNote", path),
    writeNote: (path, text) => call("writeNote", path, text),
    writeFile: (path, text) => call("writeFile", path, text),
    createNote: (folder, name, documentType) =>
      call("createNote", folder, name, documentType),
    writeFileBytes: (path, bytes) => call("writeFileBytes", path, bytes),
    createFile: (folder, name, text) => call("createFile", folder, name, text),
    copyFile: (path) => call("copyFile", path),
    createFromTemplate: (template, folder, name, now) =>
      call("createFromTemplate", template, folder, name, now),
    insertTemplate: (template, note, now) =>
      call("insertTemplate", template, note, now),
    createFolder: (folder, name) => call("createFolder", folder, name),
    rename: (path, name) => call("rename", path, name),
    moveTo: (path, folder) => call("moveTo", path, folder),
    trash: (path) => call("trash", path),
    addClone: (path, place) => call("addClone", path, place),
    removeClone: (path, parent) => call("removeClone", path, parent),
    trashed: () => call("trashed"),
    restore: (path) => call("restore", path),
    newNoteTemplate: (place, documentType) =>
      call("newNoteTemplate", place, documentType),
    folderSettings: (folder) => call("folderSettings", folder),
    changeFolderSettings: (folder, changes) =>
      call("changeFolderSettings", folder, changes),
    createChildNote: (parent, name, template, now) =>
      call("createChildNote", parent, name, template, now),
    drawingConversion: (path, drawing) =>
      call("drawingConversion", path, drawing),
    convertDrawing: (path, hash, drawing) =>
      call("convertDrawing", path, hash, drawing),
    readSettings: () => call("readSettings"),
    hasSettings: () => call("hasSettings"),
    writeSettings: (settings) => call("writeSettings", settings),
    listSnippets: () => call("listSnippets"),
    listPlugins: () => call("listPlugins"),
    readPluginFile: (id, path) => call("readPluginFile", id, path),
    readLayout: () => call("readLayout"),
    writeLayout: (layout) => call("writeLayout", layout),
    readProperties: (text, documentType) =>
      call("readProperties", text, documentType),
    writeProperties: (text, properties, documentType) =>
      call("writeProperties", text, properties, documentType),
    resolveLink: (from, target) => call("resolveLink", from, target),
    linkTarget: (from, path) => call("linkTarget", from, path),
    noteHeadings: (path) => call("noteHeadings", path),
    listNotes: () => call("listNotes"),
    listProperties: () => call("listProperties"),
    propertyTypes: () => call("propertyTypes"),
    setPropertyType: (key, type) => call("setPropertyType", key, type),
    setPropertyHidden: (key, hidden) => call("setPropertyHidden", key, hidden),
    readDictionary: () => call("readDictionary"),
    addWord: (word) => call("addWord", word),
    removeWord: (word) => call("removeWord", word),
    search: (query) => call("search", query),
    pendingText: (documentType) => call("pendingText", documentType),
    contentHash: (path) => call("contentHash", path),
    setText: (path, pages, hash) => call("setText", path, pages, hash),
    clearText: (documentType) => call("clearText", documentType),
    backlinks: (path) => call("backlinks", path),
    sheetBacklinks: (path) => call("sheetBacklinks", path),
    unreadLinks: () => call("unreadLinks"),
    unreadable: () => call("unreadable"),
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
    async lastVault() {
      const [vault] = await call("recentVaults")
      return vault ?? null
    },
    watchVault(onDelta) {
      if (disposed) return () => {}
      watchers.add(onDelta)
      events.start()
      return () => {
        watchers.delete(onDelta)
        // Another may take its place at once.
        queueMicrotask(() => {
          if (watchers.size === 0) events.stop()
        })
      }
    },
    watchConnection(onChange) {
      connectionWatchers.add(onChange)
      return () => {
        connectionWatchers.delete(onChange)
      }
    },
    reconnect() {
      session += 1
      events.reopen()
    },
    dispose() {
      disposed = true
      watchers.clear()
      connectionWatchers.clear()
      events.stop()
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
