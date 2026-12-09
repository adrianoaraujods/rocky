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

  /**
   * The properties in a note's `text` (ADR-0020): the YAML header at the top
   * of the note, inside a Typst block comment. Needs no open vault.
   */
  readProperties(text: string): Promise<NoteProperties>

  /**
   * `text` with its properties replaced by `properties`, in that order: the
   * header is added when there is none and removed when `properties` is
   * empty; the rest of the text is kept as it is. Fails with
   * `InvalidProperties` when the header is never closed, or a value would
   * break the Typst comment around the header. Needs no open vault.
   */
  writeProperties(text: string, properties: Property[]): Promise<string>

  /**
   * What the link `target` (the text after `rocky:`), written in the note
   * at `from`, points at (ADR-0021): a bare note name (matching note names
   * and aliases), the shortest unique path, a vault-root path
   * (`/Work/Ideas.typ`) or a path relative to `from` (`../Ideas.typ`), with
   * an optional `#heading`. A target matching several notes or files is
   * ambiguous, never resolved silently.
   */
  resolveLink(from: string, target: string): Promise<LinkResolution>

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
  /**
   * Why this note's or folder's name breaks the note-name rules (it was made
   * outside Rocky); absent when the name is fine.
   */
  nameProblem?: string
  /** Folders first, then files, each by name ignoring case. */
  children: TreeNode[]
}

/** A property's value: any YAML value. Mappings keep their order. */
export type PropertyValue =
  | null
  | boolean
  | number
  | string
  | PropertyValue[]
  | { [key: string]: PropertyValue }

/** One property of a note, in header order. */
export type Property = { key: string; value: PropertyValue }

/** The keys Rocky gives meaning to; every other key is an attribute. */
export const RESERVED_PROPERTIES = [
  "title",
  "aliases",
  "parents",
  "cssclasses",
  "tags",
] as const

/** A note's properties, read from its text. Ranges are UTF-16 offsets. */
export type NoteProperties = {
  /** Every property, reserved or not, in header order. */
  properties: Property[]
  /** The `title` property, when it is text. */
  title: string | null
  /** Where the header is, from its first line to its closing line. */
  header: { from: number; to: number } | null
  /** Why the header could not be read in full; the note still renders. */
  error: { message: string; from: number; to: number } | null
}

/**
 * What a `rocky:` link target points at. `path` and `candidates` are
 * vault-relative; `heading` is the text after `#`, when there is one.
 */
export type LinkResolution =
  | { status: "resolved"; path: string; heading: string | null }
  | { status: "missing"; heading: string | null }
  | { status: "ambiguous"; candidates: string[]; heading: string | null }

/** The scheme of a link to something in the vault (ADR-0021). */
export const ROCKY_SCHEME = "rocky:"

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
  /** The properties cannot be written into the note. */
  | "InvalidProperties"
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
