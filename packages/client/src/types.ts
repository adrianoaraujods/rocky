/**
 * The core client interface: everything the UI asks of a vault (ADR-0016).
 * Every transport (Web Worker, later Tauri commands and HTTP) serves this
 * same interface; only the app entry points (`apps/*`) pick one.
 */
export interface Client {
  /**
   * Opens `vault` and builds its index, replacing the vault that was open.
   * Every other call works on the open vault and fails with `NoVault`
   * before one is opened.
   */
  openVault(vault: VaultRef): Promise<void>

  /** The open vault's folder tree, rooted at the vault root. */
  tree(): Promise<TreeNode>

  /** The text of the note at `path` (vault-relative, `/`-separated). */
  readNote(path: string): Promise<string>

  /** Saves `text` as the note at `path`, creating it when needed. */
  writeNote(path: string, text: string): Promise<void>

  /**
   * Creates an empty note named `name` (a note name, without `.typ`) in
   * `folder` ("" for the vault root) and resolves to its path. Fails with
   * `InvalidName` when the name breaks the note-name rules, `AlreadyExists`
   * when something has that name, and `NotFound` when the folder is not in
   * the tree.
   */
  createNote(folder: string, name: string): Promise<string>

  /** Creates an empty folder in `folder`, like `createNote`. */
  createFolder(folder: string, name: string): Promise<string>

  /**
   * Renames the note or folder at `path` to `name` and resolves to its new
   * path. A note's name is its filename without `.typ`, so its file is
   * renamed. Fails like `createNote`, keeping the old name.
   */
  rename(path: string, name: string): Promise<string>

  /** Stops the transport; pending and later calls fail. */
  dispose(): void
}

/**
 * Which vault to open. A browser vault lives in the browser's own storage
 * (OPFS), under its name.
 */
export type VaultRef = { kind: "browser"; name: string }

/** One node of the vault's tree: a folder, a note or another file. */
export type TreeNode = {
  /** The file or folder name, with its extension; empty for the root. */
  name: string
  /** Vault-relative and `/`-separated; empty for the root. */
  path: string
  kind: "folder" | "note" | "file"
  /**
   * Why this note's or folder's name breaks the note-name rules (it was made
   * outside Rocky); absent when the name is fine.
   */
  nameProblem?: string
  /** Folders first, then files, each by name ignoring case. */
  children: TreeNode[]
}

/** Why a client call failed. */
export type ClientErrorCode =
  /** No vault is open yet. */
  | "NoVault"
  /** Nothing is at the path, or the vault ignores it. */
  | "NotFound"
  /** The path is not a note (a `.typ` file). */
  | "NotANote"
  /** The path, or the vault name, is not valid. */
  | "InvalidPath"
  /** The name breaks the note-name rules; the message says why. */
  | "InvalidName"
  /** Something with that name already exists. */
  | "AlreadyExists"
  /** The storage behind the vault failed. */
  | "Storage"
  /** Anything else, such as a disposed client. */
  | "Unknown"

export class ClientError extends Error {
  readonly code: ClientErrorCode

  constructor(code: ClientErrorCode, message: string) {
    super(message)
    this.name = "ClientError"
    this.code = code
  }
}
