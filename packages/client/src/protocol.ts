/**
 * Messages between the Worker transport's two sides: `createWorkerClient`
 * (the app's side) and `serveVault` (the worker's side). Internal to this
 * package.
 */
import type {
  ChildNote,
  ClientErrorCode,
  DrawingConversion,
  FolderChanges,
  FolderDetails,
  Heading,
  LinkResolution,
  LinkRewrite,
  MadeFile,
  NoteInEditor,
  NoteProperties,
  NoteSummary,
  PropertyHiding,
  PropertyType,
  PropertyTypes,
  PropertyUse,
  SheetBacklink,
  Unreadable,
  UnreadLinks,
  PluginFolder,
  Property,
  SearchResult,
  Snippet,
  TemplateInsertion,
  Trash,
  VaultDelta,
  VaultRef,
  WorkspaceSettings,
} from "./types.ts"
import type { TreeChanges } from "./tree.ts"

export type Calls = {
  openVault: { args: [vault: VaultRef]; result: string | undefined }
  /** What changed in the tree since the revision `since`, or all of it. */
  tree: { args: [since?: string]; result: TreeChanges }
  readNote: { args: [path: string]; result: string }
  writeNote: { args: [path: string, text: string]; result: undefined }
  writeFile: { args: [path: string, text: string]; result: undefined }
  writeFileBytes: {
    args: [path: string, bytes: Uint8Array]
    result: undefined
  }
  createNote: {
    args: [folder: string, name: string, documentType?: string]
    result: string
  }
  createFile: {
    args: [folder: string, name: string, text: string]
    result: string
  }
  copyFile: { args: [path: string]; result: string }
  createFromTemplate: {
    args: [template: string, folder: string, name: string, now: string]
    result: MadeFile
  }
  insertTemplate: {
    args: [template: string, note: NoteInEditor, now: string]
    result: TemplateInsertion
  }
  createFolder: { args: [folder: string, name: string]; result: string }
  rename: { args: [path: string, name: string]; result: string }
  moveTo: { args: [path: string, folder: string]; result: string }
  newNoteTemplate: {
    args: [place: string, documentType?: string]
    result: string | null
  }
  folderSettings: { args: [folder: string]; result: FolderDetails }
  changeFolderSettings: {
    args: [folder: string, changes: FolderChanges]
    result: undefined
  }
  createChildNote: {
    args: [parent: string, name: string, template?: string, now?: string]
    result: ChildNote
  }
  drawingConversion: {
    args: [path: string, drawing: string]
    result: DrawingConversion
  }
  convertDrawing: {
    args: [path: string, hash: string, drawing: string]
    result: string
  }
  readSettings: { args: []; result: WorkspaceSettings }
  hasSettings: { args: []; result: boolean }
  writeSettings: { args: [settings: WorkspaceSettings]; result: undefined }
  listSnippets: { args: []; result: Snippet[] }
  listPlugins: { args: []; result: PluginFolder[] }
  readPluginFile: {
    args: [id: string, path: string]
    result: string | null
  }
  readLayout: { args: []; result: string | null }
  writeLayout: { args: [layout: string]; result: undefined }
  readProperties: {
    args: [text: string, documentType?: string]
    result: NoteProperties
  }
  writeProperties: {
    args: [text: string, properties: Property[], documentType?: string]
    result: string
  }
  trash: { args: [path: string]; result: undefined }
  addClone: { args: [path: string, place: string]; result: ChildNote }
  removeClone: {
    args: [path: string, parent: string]
    result: undefined
  }
  trashed: { args: []; result: Trash }
  restore: { args: [path: string]; result: string }
  resolveLink: {
    args: [from: string, target: string]
    result: LinkResolution
  }
  linkTarget: { args: [from: string, path: string]; result: string }
  noteHeadings: { args: [path: string]; result: Heading[] }
  listNotes: { args: []; result: NoteSummary[] }
  listProperties: { args: []; result: PropertyUse[] }
  propertyTypes: { args: []; result: PropertyTypes[] }
  setPropertyHidden: {
    args: [key: string, hidden: PropertyHiding | null]
    result: undefined
  }
  setPropertyType: {
    args: [key: string, type: PropertyType | null]
    result: undefined
  }
  readDictionary: { args: []; result: string[] }
  addWord: { args: [word: string]; result: undefined }
  removeWord: { args: [word: string]; result: undefined }
  search: { args: [query: string]; result: SearchResult[] }
  pendingText: { args: [documentType: string]; result: string[] }
  contentHash: { args: [path: string]; result: string | null }
  setText: {
    args: [path: string, pages: string[], hash: string]
    result: undefined
  }
  clearText: { args: [documentType: string]; result: undefined }
  backlinks: { args: [path: string]; result: string[] }
  sheetBacklinks: { args: [path: string]; result: SheetBacklink[] }
  unreadLinks: { args: []; result: UnreadLinks[] }
  unreadable: { args: []; result: Unreadable[] }
  usedBy: { args: [path: string]; result: string[] }
  dependents: { args: [path: string]; result: string[] }
  readFile: { args: [path: string]; result: Uint8Array | null }
  renameRewrites: {
    args: [path: string, name: string]
    result: LinkRewrite[]
  }
  moveRewrites: {
    args: [path: string, folder: string]
    result: LinkRewrite[]
  }
  applyLinkRewrites: { args: [rewrites: LinkRewrite[]]; result: undefined }
  recentVaults: { args: []; result: VaultRef[] }
  removeRecentVault: { args: [vault: VaultRef]; result: undefined }
  lastVault: { args: []; result: VaultRef | null }
  exportVault: { args: []; result: Uint8Array }
}

export type Method = keyof Calls

export type Request = {
  [M in Method]: { id: number; method: M; args: Calls[M]["args"] }
}[Method]

export type Response =
  | { id: number; ok: true; value: unknown }
  | {
      id: number
      ok: false
      error: { code: ClientErrorCode; message: string }
    }

/**
 * A message the worker sends on its own, not answering a call: the
 * watcher's sweep (issue #60) found what changed in the vault's storage
 * outside Rocky, as index deltas.
 */
export type Event = { event: "vaultChanged"; delta: VaultDelta }

/** The part of `MessagePort`, `Worker` and a worker's global both sides use. */
export type Port = {
  postMessage(message: unknown): void
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void
  start?(): void
  close?(): void
  terminate?(): void
}
