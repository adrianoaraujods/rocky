/**
 * `@rocky/client`: the core client interface the UI uses to reach a vault
 * (ADR-0016). Shells pick a transport: web apps get the Worker transport
 * from `@rocky/client/web`, Tauri apps the commands transport from
 * `@rocky/client/tauri`.
 */
export { toBase64 } from "./base64.ts"
export type { Port } from "./protocol.ts"
export { htmlOf, type PagePrinter } from "./page-printer.ts"
export { createWorkerClient } from "./worker-client.ts"
export type {
  WebPageBounds,
  WebPageEvent,
  WebPageHost,
  WebPageOptions,
  WebPageSession,
} from "./web-pages.ts"
export type { WindowFrame, WindowHost } from "./window.ts"
export type { WindowPlace, WindowsHost } from "./windows.ts"
export {
  type ChildNote,
  type Client,
  ClientError,
  FileChangedError,
  type FolderChanges,
  type FolderDetails,
  type FolderEntry,
  type FolderItem,
  type FolderLink,
  type FolderSeparator,
  type FolderSettings,
  type Heading,
  type LinkResolution,
  type LinkRewrite,
  type LinkTargetStyle,
  type MadeFile,
  type NoteInEditor,
  type MarkdownLinks,
  type ClientErrorCode,
  type DrawingConversion,
  type NameCollisions,
  type NoteProperties,
  type NoteSummary,
  type PropertyHiding,
  type PropertyType,
  type PropertyTypes,
  type PropertyUse,
  type SheetBacklink,
  type Unreadable,
  type UnreadLinks,
  type PluginFolder,
  type Property,
  type PropertyValue,
  RESERVED_PROPERTIES,
  type ScriptInput,
  type ScriptOutcome,
  type ScriptQuestion,
  type SearchMatch,
  type SearchResult,
  type Snippet,
  type TemplateInsertion,
  type TemplateScriptHost,
  type TerminalHost,
  type TerminalListener,
  type TerminalOptions,
  type TerminalSession,
  type Trash,
  type TrashEntry,
  type TreeExtra,
  type TreeNode,
  type VaultDelta,
  type VaultRef,
  vaultName,
  type WorkspaceSettings,
} from "./types.ts"
export type { SelectedFile, SelectedFilesHost } from "./selected-files.ts"
