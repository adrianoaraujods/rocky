import type { Calls, Event, Method, Port, Response } from "./protocol.ts"
import { treeReader } from "./tree.ts"
import { type Client, ClientError, type VaultDelta } from "./types.ts"

/**
 * The Worker transport, app side: a `Client` whose calls run in the vault
 * served on the other end of `port` (a Web Worker running this package's
 * worker, or a `MessagePort` in tests).
 */
export function createWorkerClient(port: Port): Client {
  let nextId = 0
  let disposed = false
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  const watchers = new Set<(delta: VaultDelta) => void>()

  port.addEventListener("message", (event: MessageEvent<Response | Event>) => {
    const message = event.data
    if ("id" in message) {
      const waiting = pending.get(message.id)
      if (!waiting) return
      pending.delete(message.id)
      if (message.ok) waiting.resolve(message.value)
      else
        waiting.reject(
          new ClientError(message.error.code, message.error.message),
        )
      return
    }
    // The watcher's sweep found external changes (issue #60).
    if (message.event === "vaultChanged")
      for (const watch of watchers) watch(message.delta)
  })
  port.start?.()

  function call<M extends Method>(
    method: M,
    ...args: Calls[M]["args"]
  ): Promise<Calls[M]["result"]> {
    if (disposed)
      return Promise.reject(
        new ClientError("Unknown", "The client was disposed"),
      )
    const id = nextId++
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      port.postMessage({ id, method, args })
    })
  }

  return {
    openVault: (vault) => call("openVault", vault),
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
    trash: (path) => call("trash", path),
    addClone: (path, place) => call("addClone", path, place),
    removeClone: (path, parent) => call("removeClone", path, parent),
    trashed: () => call("trashed"),
    restore: (path) => call("restore", path),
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
    readFile: (path) => call("readFile", path),
    renameRewrites: (path, name) => call("renameRewrites", path, name),
    moveRewrites: (path, folder) => call("moveRewrites", path, folder),
    applyLinkRewrites: (rewrites) => call("applyLinkRewrites", rewrites),
    recentVaults: () => call("recentVaults"),
    removeRecentVault: (vault) => call("removeRecentVault", vault),
    lastVault: () => call("lastVault"),
    exportVault: () => call("exportVault"),
    watchVault(onDelta) {
      watchers.add(onDelta)
      return () => watchers.delete(onDelta)
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const { reject } of pending.values())
        reject(new ClientError("Unknown", "The client was disposed"))
      pending.clear()
      watchers.clear()
      port.terminate?.()
      port.close?.()
    },
  }
}
