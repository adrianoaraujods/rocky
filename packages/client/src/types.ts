/**
 * The core client interface: everything the UI asks of a vault (ADR-0016).
 * Every transport (Web Worker, Tauri commands, later HTTP) serves this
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

  /** The vaults opened recently, most recent first. */
  recentVaults(): Promise<VaultRef[]>

  /** Stops the transport; pending and later calls fail. */
  dispose(): void
}

/**
 * Which vault to open. A browser vault lives in the browser's own storage
 * (OPFS), under its name; a folder vault is a folder on the device (desktop),
 * by its absolute path.
 */
export type VaultRef =
  | { kind: "browser"; name: string }
  | { kind: "folder"; path: string }

/** What to call `vault` in the UI: its name, or its folder's name. */
export function vaultName(vault: VaultRef): string {
  if (vault.kind === "browser") return vault.name
  return vault.path.split(/[/\\]/).findLast(Boolean) ?? vault.path
}

/** One node of the vault's tree: a folder, a note or another file. */
export type TreeNode = {
  /** The file or folder name, with its extension; empty for the root. */
  name: string
  /** Vault-relative and `/`-separated; empty for the root. */
  path: string
  kind: "folder" | "note" | "file"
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
