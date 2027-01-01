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
   *
   * Resolves to why this device could not save that `vault` was opened, for
   * `recentVaults` and `lastVault`; to nothing when it could.
   */
  openVault(vault: VaultRef): Promise<string | null | undefined>

  /** The open vault's folder tree, rooted at the vault root. */
  tree(): Promise<TreeNode>

  /**
   * The text of the note at `path` (vault-relative, `/`-separated), without
   * the UTF-8 byte order mark its file may start with.
   */
  readNote(path: string): Promise<string>

  /**
   * Saves `text` as the note at `path`, creating it when needed. A byte order
   * mark the file has stays, and none is ever added.
   *
   * `base` is the text it was made on. Where windows share a vault (the
   * desktop app), it fails with `FileChangedError`, and saves nothing, when the
   * file holds something else by now. Others take no notice of it.
   */
  writeNote(path: string, text: string, base?: string): Promise<void>

  /**
   * Saves `text` as the existing file at `path` (issue #92): code and other
   * text files, which `writeNote` refuses. A note goes through the same
   * path as `writeNote`, and a byte order mark stays as it does there. Fails with `NotFound` for a folder, an ignored
   * path or a path the vault does not hold; it never creates files.
   * `base` is as in `writeNote`.
   */
  writeFile(path: string, text: string, base?: string): Promise<void>

  /**
   * Creates the file `name` (with its extension) in `folder` ("" for the
   * vault root) holding `text`, and resolves to its path: a plugin's own kind
   * of file, such as a drawing. Fails like `createNote` (`InvalidName`,
   * `AlreadyExists`, `NotFound`), and also for a name whose type is a note
   * type: notes go through `createNote`.
   */
  createFile(folder: string, name: string, text: string): Promise<string>

  /**
   * Copies the note or file at `path`, byte for byte, in the same folder, and
   * resolves to the copy's path. Its name has the first free number, from 1:
   * `Ideas 2.typ` for `Ideas 1.typ`; for a note, one that no note in the vault
   * has. Never writes over a file. Fails with `NotFound` for a path that is not
   * in the vault, `InvalidName` for a note whose name breaks the rules, and also
   * for a folder.
   */
  copyFile(path: string): Promise<string>

  /**
   * Creates a file named `name` (without its extension) in `folder` from the
   * file at `template`, and resolves to its path and where the cursor goes. It
   * is of the template's type and holds what that does, with each `{{ title }}`,
   * `{{ today }}`, `{{ now }}` and `{{ cursor }}` filled in: in the text and
   * properties of a note, the text of a drawing, the cells of a spreadsheet.
   * `now` is the user's local time,
   * `2026-12-24T14:30:05`. Fails as `createNote` does, and with
   * `InvalidTemplate` when the template asks for something else, saying what
   * and on which line; then there is no new file.
   *
   * `values` is the JSON object that the template's script printed, whose keys
   * are more names for it. It stays text, so that its numbers are not changed on
   * the way. Only the desktop's transport takes it, as only the desktop runs
   * scripts (ADR-0042).
   */
  createFromTemplate(
    template: string,
    folder: string,
    name: string,
    now: string,
    values?: string,
  ): Promise<MadeFile>

  /**
   * Fails as `createFromTemplate` would for the name, or `createChildNote` when
   * `place` is a note, and makes nothing: for before a template's script runs.
   * Only the desktop has it, as only the desktop runs scripts.
   */
  checkFromTemplate?(
    template: string,
    place: string,
    name: string,
  ): Promise<void>

  /**
   * What puts the note at `template` in `note`, which is being edited: its text
   * in place of the selected text, and its properties merged with the note's,
   * whose own values win. `{{ title }}` is the note's title, and `values` as for
   * `createFromTemplate`. It writes nothing.
   * Fails with `InvalidTemplate` as `createFromTemplate` does, and with
   * `InvalidProperties` when the note's properties cannot take more.
   */
  insertTemplate(
    template: string,
    note: NoteInEditor,
    now: string,
    values?: string,
  ): Promise<TemplateInsertion>

  /**
   * Saves `bytes`, exactly, as the existing file at `path`, as `writeFile` does text:
   * for a plugin's binary files, such as a spreadsheet's `.xlsx`. Fails with
   * `NotFound` for a path that is not an indexed file, and for a note whose
   * bytes are not UTF-8; it never creates files. With `base`, where `writeFile`
   * heeds one, it fails with `Changed` when the file holds other bytes.
   */
  writeFileBytes(
    path: string,
    bytes: Uint8Array,
    base?: Uint8Array,
  ): Promise<void>

  /**
   * Creates an empty note named `name` (a note name, without its extension)
   * in `folder` ("" for the vault root) and resolves to its path. The note is
   * of the note type with id `documentType` (`typst`, `markdown`), or of the
   * vault's default note type (`defaultNoteType` setting) when it is left
   * out. Fails with `InvalidName` when the name breaks the note-name rules,
   * `AlreadyExists` when something has that name, `NotFound` when the folder
   * is not in the tree, and `UnknownNoteType` when the vault has no such
   * note type on (the Markdown plugin is off, say).
   */
  createNote(
    folder: string,
    name: string,
    documentType?: string,
  ): Promise<string>

  /** Creates an empty folder in `folder`, like `createNote`. */
  createFolder(folder: string, name: string): Promise<string>

  /**
   * Renames the note, file or folder at `path` and resolves to its new path.
   * Notes and files take a name without their extension, which stays.
   * Fails like `createNote`, keeping the old name.
   */
  rename(path: string, name: string): Promise<string>

  /**
   * Moves the note, file or folder at `path` into `folder` ("" for the vault
   * root) and resolves to its new path. A note keeps its name, so its file
   * keeps its name; a folder and its folder note (ADR-0022) move together,
   * whichever of the two is moved. Fails with `InvalidPath` for the root or a
   * folder moved into itself or inside it, `NotFound` when the entry or the
   * folder is not in the tree, and `AlreadyExists` when the move would land on
   * a taken path, moving nothing.
   */
  moveTo(path: string, folder: string): Promise<string>

  /** The open vault's workspace settings (`.rocky/settings.json`). */
  readSettings(): Promise<WorkspaceSettings>

  /**
   * Whether the open vault has saved settings (`.rocky/settings.json`). A
   * vault without them is being opened for the first time, so the app offers
   * a profile (issue #106); the default settings apply until one is picked.
   */
  hasSettings(): Promise<boolean>

  /**
   * Saves `settings` as the open vault's workspace settings and applies
   * them at once (changed ignore patterns change the tree). Keys Rocky does
   * not know are kept, so pass back what `readSettings` gave, changed.
   */
  writeSettings(settings: WorkspaceSettings): Promise<void>

  /**
   * The CSS files in the open vault's `.rocky/snippets/`, sorted by name
   * (issue #72). Workspace settings name the enabled ones.
   */
  listSnippets(): Promise<Snippet[]>

  /**
   * The folders in the open vault's `.rocky/plugins/`, sorted by name
   * (issue #91, ADR-0029): each third-party plugin's id and the text of its
   * `rocky-plugin.json`. Empty until the vault allows third-party plugins
   * (`allowThirdPartyPlugins` in the workspace settings).
   */
  listPlugins(): Promise<PluginFolder[]>

  /**
   * The text of the file at `path` inside the folder of third-party plugin
   * `id` (issue #91), or null when there is none, and always null until the
   * vault allows third-party plugins. Fails with `InvalidPath` for an `id` or
   * `path` that leaves the plugin's folder.
   */
  readPluginFile(id: string, path: string): Promise<string | null>

  /**
   * The open vault's saved window layout (issue #87, ADR-0028), as the text
   * of `.rocky/layout.json`, or null when the vault has none yet. The app
   * owns the text's shape; the vault only keeps it, apart from
   * `settings.json`.
   */
  readLayout(): Promise<string | null>

  /** Saves `layout` as the open vault's window layout. */
  writeLayout(layout: string): Promise<void>

  /**
   * Creates an empty note named `name` as a child of `parent`: a folder or
   * any note (ADR-0025). A plain note `X.typ` first becomes the folder note
   * `X/X.typ` and the child goes in `X/`; a folder note's child goes in its
   * folder. Resolves to the new note and where the parent is now. With
   * `template`, the note is made from that as `createFromTemplate` does, `now`
   * and `values` included. Fails like `createNote`, moving nothing.
   */
  createChildNote(
    parent: string,
    name: string,
    template?: string,
    now?: string,
    values?: string,
  ): Promise<ChildNote>

  /**
   * The template that a new note of `documentType`, or of the default type,
   * starts from in the folder at `place`, or inside the note there: the one of
   * the closest folder whose settings say one (ADR-0043). Null when there is
   * none, or it is not there any more, or templates are off.
   */
  newNoteTemplate(place: string, documentType?: string): Promise<string | null>

  /** The settings of `folder`, "" for the vault itself, as its file is now. */
  folderSettings(folder: string): Promise<FolderDetails>

  /**
   * Changes the settings of `folder` in its `.rocky.json`; the rest of the file
   * stays as it is, and there is no file when nothing is left in it. Fails, and
   * writes nothing, when the file is not valid JSON.
   */
  changeFolderSettings(folder: string, changes: FolderChanges): Promise<void>

  /**
   * What converting the Obsidian drawing at `path` to `drawing`, the text of an
   * `.excalidraw` file, would do (ADR-0038): planned, with nothing written.
   * Fails as `convertDrawing` does.
   */
  drawingConversion(path: string, drawing: string): Promise<DrawingConversion>

  /**
   * Converts the Obsidian drawing at `path` to `drawing`, and resolves to the
   * path of the `.excalidraw` file made beside it. The links to it are updated,
   * and the original goes to the trash, last. `hash` is the original's
   * `contentHash` from before `drawing` was made of it. Fails with
   * `AlreadyExists` or `DuplicateName` when the name is taken, `NotANote` when
   * it is no Obsidian drawing, and also when a step fails or the original
   * changed: it stays then, and what was done is undone.
   */
  convertDrawing(path: string, hash: string, drawing: string): Promise<string>

  /**
   * The properties in a note's `text` (ADR-0020): the YAML header at the top
   * of the note, inside a Typst block comment. The note's `documentType` says
   * where they are otherwise: in the frontmatter of a `markdown` note
   * (ADR-0031), or the `properties` entry of the JSON of a `drawing`
   * (ADR-0038). Needs no open vault.
   */
  readProperties(text: string, documentType?: string): Promise<NoteProperties>

  /**
   * `text` with its properties replaced by `properties`, in that order: the
   * header is added when there is none and removed when `properties` is
   * empty; the rest of the text is kept as it is. Fails with
   * `InvalidProperties` when the header is never closed, or a value would
   * break the Typst comment around the header, or a drawing's JSON cannot be
   * read. Needs no open vault.
   */
  writeProperties(
    text: string,
    properties: Property[],
    documentType?: string,
  ): Promise<string>

  /**
   * Moves the note, file or folder at `path` (with its contents) to the
   * trash: the operating system's trash on desktop, else the vault's
   * fallback trash in `.rocky/trash/`. Rocky never destroys files. Fails
   * with `NotFound` when `path` is not in the tree.
   */
  trash(path: string): Promise<void>

  /**
   * Shows what is at `path` in the folder at `place` too, after what that has in
   * its order (ADR-0043). A note there has its folder do so; a plain one
   * becomes a folder note first, as in `createChildNote`, and `parent` is where
   * it is then. Fails when it is there already, or when a folder would show
   * inside itself.
   */
  addClone(path: string, place: string): Promise<ChildNote>

  /**
   * Removes the clone position of what is at `path` from under the exact
   * folder `parent` (its tree node's `cloneParent`): its entry in the folder's
   * settings. The file and its other positions stay. Fails with `NotFound` when that clone position
   * does not exist.
   */
  removeClone(path: string, parent: string): Promise<void>

  /** The open vault's trash: where deletes go, and the fallback trash. */
  trashed(): Promise<Trash>

  /**
   * Moves the fallback-trash entry at `path` (a `TrashEntry.path`) back to
   * its original path, recreating the folders it was in, and resolves to
   * that path. Fails with `AlreadyExists`, leaving it in the trash, when
   * something is at that path now, and `NotFound` when no entry is at
   * `path`.
   */
  restore(path: string): Promise<string>

  /**
   * What the link `target`, written in the note at `from`, points at
   * (ADR-0021, scheme-less per ADR-0030): a bare note name (matching note
   * names and aliases), the shortest unique path, a vault-root path
   * (`/Work/Ideas.typ`) or a path relative to `from` (`../Ideas.typ`), with
   * an optional `#heading`. A target matching several notes or files is
   * ambiguous, never resolved silently.
   */
  resolveLink(from: string, target: string): Promise<LinkResolution>

  /**
   * The target a new link to `path`, written in the note at `from`, should
   * carry, in the workspace setting's style (`linkTarget`, ADR-0021): the
   * shortest target (the bare note name when it is unique, else the shortest
   * unique path), a vault-root path (`/Work/Ideas.typ`) or a path relative to
   * `from` (`../Work/Ideas.typ`). An optional `#heading` follows the target;
   * this is the target without one.
   */
  linkTarget(from: string, path: string): Promise<string>

  /**
   * The headings in the note at `path` (issue #63): each `=` heading, with
   * its text and, when it has one, its Typst label. Empty for a note
   * without headings, and for anything that is not a note or not there.
   */
  noteHeadings(path: string): Promise<Heading[]>

  /**
   * Every note with its title and aliases, sorted by path. It answers from
   * the vault index, so it is quick in a vault of any size: use it, not
   * `readNote` on each note, to list notes.
   */
  listNotes(): Promise<NoteSummary[]>

  /**
   * Each property key with its values and how many notes use them, the most
   * used first. It answers from the vault index, and leaves hidden notes out
   * as `listNotes` does.
   */
  listProperties(): Promise<PropertyUse[]>

  /**
   * What is known of the type of each property key that a note uses or that has
   * one, and when each is hidden, by key. Reserved keys have no type and are
   * there only when hidden. Notes count as in `listProperties`.
   */
  propertyTypes(): Promise<PropertyTypes[]>

  /**
   * Chooses the type of the property `key` for every note, in the vault's
   * `.rocky/properties.json`; null leaves it to what the notes use. No note is
   * written.
   */
  setPropertyType(key: string, type: PropertyType | null): Promise<void>

  /**
   * Hides the property `key` in every note's panel, in the same file; null
   * shows it. No note is written.
   */
  setPropertyHidden(key: string, hidden: PropertyHiding | null): Promise<void>

  /**
   * The words the user added to the vault's spelling, from its
   * `.rocky/dictionary.txt`. Once they were read, `watchVault` has that file
   * among those changed whenever it changes, by Rocky too.
   */
  readDictionary(): Promise<string[]>

  /**
   * Adds `word` to them as it is written. `InvalidWord`
   * when it is not one word.
   */
  addWord(word: string): Promise<void>

  /** Takes `word` out of them. */
  removeWord(word: string): Promise<void>

  /**
   * Searches every note's content for `query`, case-insensitively (issue
   * #71). Matching notes are sorted by path and carry each matching line as
   * context. Other files are not searched; an empty query matches nothing.
   */
  search(query: string): Promise<SearchResult[]>

  /**
   * The indexed files of `documentType` (a document type id such as `pdf`)
   * whose text a plugin has yet to extract for search, or whose file changed
   * since (issue #94): what the plugin has to read next. Empty while the
   * plugin never offers text.
   */
  pendingText(documentType: string): Promise<string[]>

  /**
   * What tells the content the file at `path` has now from any other, for
   * `setText`. Null for a path that is not an indexed file.
   */
  contentHash(path: string): Promise<string | null>

  /**
   * Keeps `pages` (one entry per page, lines separated by `\n`) as the
   * searchable text of the file at `path` (issue #94). Search then finds the
   * file by it until the file changes. Fails with `NotFound` for a path that
   * is not an indexed file of a plugin's document type: notes are searched as
   * they are. `hash` is the file's `contentHash` from before it was read to
   * extract the text: when the file changed since, the text is dropped and the
   * file stays pending, and `watchVault` reports the change.
   */
  setText(path: string, pages: string[], hash: string): Promise<void>

  /**
   * Drops everything extracted for `documentType`, as its plugin turns the
   * text off (issue #94): nothing of it stays in the index or on disk.
   */
  clearText(documentType: string): Promise<void>

  /**
   * The notes that link to the note at `path`, sorted by path (issue #65):
   * every note whose text carries a link that resolves to it,
   * however the target is written. A link that resolves to several notes or
   * to nothing is no note's backlink, a note is not its own backlink, and
   * files never appear as backlinks.
   */
  backlinks(path: string): Promise<string[]>

  /**
   * The cells of spreadsheets that link to the note or file at `path`, by
   * spreadsheet: links of `.xlsx` cells, and `[[Ideas]]` alone in a `.csv` cell.
   */
  sheetBacklinks(path: string): Promise<SheetBacklink[]>

  /**
   * The spreadsheets and notes whose links cannot be read, sorted by path. Renaming or
   * moving what they link to leaves them as they are.
   */
  unreadLinks(): Promise<UnreadLinks[]>

  /**
   * The folders and files that could not be read when they were last looked
   * at, sorted by path. They are in the tree, without what is in them.
   */
  unreadable(): Promise<Unreadable[]>

  /**
   * The notes that import, include or read `path` directly (ADR-0024, issue
   * #68), sorted by path: every note whose `#import`, `#include` or call such
   * as `image()` or `csv()` resolves to `path`. Empty when none do.
   */
  usedBy(path: string): Promise<string[]>

  /**
   * Every note that depends on `path` directly or transitively (issue
   * #68), sorted: with A importing B importing C, editing C invalidates
   * both B and A. A folder stands for everything in it, and neither has to
   * be there. Without duplicates, never `path` itself, and safe on import
   * cycles.
   */
  dependents(path: string): Promise<string[]>

  /**
   * The bytes of the file at `path` (issue #68): any indexed note or file,
   * as stored. `null` when the path is not in the index or storage no
   * longer holds it; `.rocky/` and ignored files are never read.
   */
  readFile(path: string): Promise<Uint8Array | null>

  /**
   * Opens the note or file at `path` in its system application (issues #78
   * and #144). Fails when the system has none for it. Only transports running on the device provide it; where it
   * is undefined, such as on the web, the tree hides non-note files while
   * the vault index still includes them for links and embeds.
   */
  openFile?(path: string): Promise<void>

  /**
   * Opens the system's file manager on the folder that holds the note, file or
   * folder at `path`, with it selected where the file manager can (issue #144).
   * Only the desktop provides it.
   */
  showInExplorer?(path: string): Promise<void>

  /**
   * The link rewrites renaming the note at `path` to `name` would make
   * (issue #67): planned, not applied — `applyLinkRewrites` applies them.
   * Empty when the rename changes nothing or breaks no link.
   */
  renameRewrites(path: string, name: string): Promise<LinkRewrite[]>

  /**
   * The link rewrites moving the note, file or folder at `path` into
   * `folder` ("" for the vault root) would make (issue #67): planned, not
   * applied — `applyLinkRewrites` applies them. Empty when the move changes
   * nothing or breaks no link.
   */
  moveRewrites(path: string, folder: string): Promise<LinkRewrite[]>

  /**
   * Applies `rewrites` (from `renameRewrites` or `moveRewrites`, issue
   * #67): each note's links are rewritten in place, so the operation's links
   * keep pointing at the same notes. Fails with `LinksNotUpdated`, once all
   * the others are updated, when some links still have their old target: their
   * note cannot be read, or changed meanwhile, or their syntax cannot hold the
   * new name.
   */
  applyLinkRewrites(rewrites: LinkRewrite[]): Promise<void>

  /** The vaults opened recently, most recent first. */
  recentVaults(): Promise<VaultRef[]>

  /**
   * Takes `vault` off `recentVaults`, and `lastVault` no longer gives it. Its
   * files stay as they are, and `openVault` lists it again. Undefined on
   * transports that always have the one vault.
   */
  removeRecentVault?(vault: VaultRef): Promise<void>

  /**
   * The vault to start in: the one opened last on this device, or the one that
   * the server has. Null when there is none, when it was taken off the recent
   * vaults, or when opening it takes a click, as a browser asks for access to a
   * folder. Without this call, Rocky starts on the picker.
   */
  lastVault?(): Promise<VaultRef | null>

  /**
   * The open vault as a zip (its bytes), for the browser to download: every
   * file it holds, except Rocky's own state (`.rocky/`) and git's (`.git/`).
   * Only transports whose storage lives in the browser provide it (the
   * Worker transport); elsewhere the files are already on the device or the
   * server, and this is undefined.
   */
  exportVault?(): Promise<Uint8Array>

  /**
   * Subscribes to the watcher's index deltas (issue #60): what changed in
   * the vault's storage outside Rocky — notes edited, files added or
   * deleted — as paths, never file bytes. Transports without a watcher
   * leave this undefined. Resolves to a function that unsubscribes; the
   * subscription otherwise lives until `dispose`. The path "" in `changed`
   * stands for the whole vault: anything in it may have changed, while
   * `watchConnection` said that nothing could be heard of it.
   */
  watchVault?(onDelta: (delta: VaultDelta) => void): () => void

  /**
   * Subscribes to whether what `watchVault` reports gets here, for a vault on
   * a server: false once the connection is lost, or cannot be made, and true
   * once it is there. It is made again by itself for as long as `watchVault`
   * has subscribers. Undefined where nothing can be lost.
   */
  watchConnection?(onChange: (connected: boolean) => void): () => void

  /** Stops the transport; pending and later calls fail. */
  dispose(): void
}

/** What an index sweep found changed outside Rocky (issue #60): paths,
 * never file bytes. */
export type VaultDelta = {
  /** Paths storage holds but the index did not: created outside Rocky. */
  added: string[]
  /** Paths the index held but storage no longer does; a deleted folder is
   * listed with everything inside it. */
  removed: string[]
  /** Paths whose content changed outside Rocky. */
  changed: string[]
}

/**
 * Which vault to open. A browser vault lives in the browser's own storage
 * (OPFS), under its name; a folder vault is a folder on the device (desktop),
 * by its absolute path; a picked vault is a folder the web user picked with
 * the File System Access API (Chromium), by the id its handle is kept under
 * in the browser, with the folder's name. A server vault is the one vault of
 * the Rocky server that served the page, under its name.
 */
export type VaultRef =
  | { kind: "browser"; name: string }
  | { kind: "folder"; path: string }
  | { kind: "server"; name: string }
  | { kind: "picked"; id: string; name: string }

/** What to call `vault` in the UI: its name, or its folder's name. */
export function vaultName(vault: VaultRef): string {
  if (
    vault.kind === "browser" ||
    vault.kind === "picked" ||
    vault.kind === "server"
  )
    return vault.name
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
   * True for an extra position, from the settings of the folder that lists it;
   * absent or false at home. A folder's has no `children`:
   * those are at its home.
   */
  clone?: boolean
  /** The exact folder holding this clone; absent at home. */
  cloneParent?: string
  /**
   * Why this note's or folder's name breaks the note-name rules (it was made
   * outside Rocky); absent when the name is fine.
   */
  nameProblem?: string
  /**
   * A folder's folder note (ADR-0022), `Projects/Projects.typ` or the one its
   * settings choose: opened from the folder's name in the tree, and not listed
   * in `children`.
   */
  folderNote?: string
  /**
   * Whether the folder's settings choose it: the two are not renamed or moved
   * together then.
   */
  folderNoteChosen?: boolean
  /** What to show instead of a folder's name, from its settings (ADR-0043). */
  title?: string
  /** Whether a folder starts open, from its settings. */
  open?: boolean
  /**
   * The `icon` property of this note, when it is text, or this folder's own
   * icon, from its settings.
   */
  icon?: string
  /** The `icon` property of `folderNote`, when it is text. */
  folderNoteIcon?: string
  /**
   * Other notes with this note's name (ignoring case), at most 10, so links to
   * that name are ambiguous; absent when the name is unique.
   */
  sameName?: string[]
  /** The name to show instead of a note's own, one that it has, from the
   * settings of the folder it is in. */
  showAs?: string
  /** Whether what is in this folder is to be listed in its place, from the
   * settings of the folder it is in. */
  inline?: boolean
  /** The separators and links of a folder, in order. */
  extras?: TreeExtra[]
  /**
   * In the order of the folder's settings, and after that what those do not
   * name: folders first, then files, each by name ignoring case.
   */
  children: TreeNode[]
}

/** A separator or link of a folder, before the child `at` of all it has. */
export type TreeExtra = { at: number } & (FolderSeparator | FolderLink)

/** A line between the items of a folder, whose label can be empty. */
export type FolderSeparator = { separator: string }

/** A link to a web page among the items of a folder. */
export type FolderLink = {
  /** An `http:` or `https:` address. */
  link: string
  title?: string
  /** As a note's `icon` property. */
  icon?: string
}

/** A file or folder among the items of the folder it is in, or of another one
 * that shows it too. */
export type FolderEntry = {
  /** Its name, with its extension; for a clone, the path of its home after a
   * slash. */
  path: string
  /** The title or alias that is shown for a note. */
  showAs?: string
  /** Whether what is in a folder is listed in its place. */
  inline?: boolean
}

/** One of the items of a folder; `other` is the text of one in its file that
 * Rocky does not understand, and keeps. */
export type FolderItem =
  | FolderEntry
  | FolderSeparator
  | FolderLink
  | { other: string }

/** The open vault's trash (ADR-0019). */
export type Trash = {
  /**
   * Whether deletes go to the operating system's trash (desktop), which is
   * where to restore them from. The fallback trash may still hold files
   * deleted elsewhere.
   */
  system: boolean
  /** What the vault's fallback trash holds, by place in the trash. */
  entries: TrashEntry[]
}

/** A file or folder in the vault's fallback trash. */
export type TrashEntry = {
  /** Where it is now, inside `.rocky/trash/`; `restore` takes this. */
  path: string
  /** The path it was deleted from, and is restored to. */
  original: string
  kind: "folder" | "note" | "file"
}

/** The settings of a folder, in its `.rocky.json` (ADR-0043). */
export type FolderSettings = {
  /** What the tree shows instead of its name. */
  title?: string
  /** As a note's `icon` property. */
  icon?: string
  /** The file name of the note in it that is its folder note. */
  index?: string
  /** Whether the tree starts with it open. */
  open?: boolean
  /**
   * What new notes in it, and in the folders inside it, start from, by document
   * type: a path with a `/` before it, or false for an empty note.
   */
  templates: Record<string, string | false>
}

/**
 * What `changeFolderSettings` changes. What is not there stays, and null takes a
 * choice back.
 */
export type FolderChanges = {
  title?: string | null
  icon?: string | null
  index?: string | null
  open?: boolean | null
  templates?: Record<string, string | false | null>
  /**
   * What the user made of `from`, the items that `folderSettings` gave: what
   * changed in the folder since then stays. With null for `to` there is no order
   * any more; that fails when it would take something that is not in `from`.
   */
  items?: { from: FolderItem[]; to: FolderItem[] | null }
}

export type FolderDetails = {
  settings: FolderSettings
  /**
   * What the closest folder around it says, of the document types that it says
   * nothing of itself.
   */
  inherited: Record<string, { template: string | false; folder: string }>
  /**
   * All that is in it, in the order of the tree, with the separators and links.
   * Neither its folder note nor its settings are there.
   */
  items: FolderItem[]
  /**
   * Why its file cannot be read. It has no settings then, and none can be
   * written.
   */
  problem?: string
}

/** What `createChildNote` made, or `addClone` shows, inside a note. */
export type ChildNote = {
  /** The new note, or what is shown. */
  path: string
  /** Where its parent is now (`X/X.typ` when it was the plain `X.typ`). */
  parent: string
  /**
   * The links to the parent, and its own, that its move breaks: planned, not
   * applied — `applyLinkRewrites` applies them. Empty when it stays.
   */
  rewrites: LinkRewrite[]
  /** As in `MadeFile`, when it was made from a template. */
  cursor?: number
}

/** What `createFromTemplate` made. */
export type MadeFile = {
  path: string
  /** Where the template has the cursor, in the file's text; none if nowhere. */
  cursor?: number
}

/** A note as its editor has it. */
export type NoteInEditor = {
  /** Its title when it has no other. */
  name: string
  text: string
  /** Where the selected text starts and ends; both the cursor without any. */
  from: number
  to: number
}

/** What puts a template in a note. */
export type TemplateInsertion = {
  /** In order, with places of the text before any of them. */
  changes: { from: number; to: number; insert: string }[]
  /** Where the cursor goes, in the text after them. */
  cursor: number
}

/** What `convertDrawing` would do. */
export type DrawingConversion = {
  /** The `.excalidraw` file it makes. */
  path: string
  /** The links it updates, those in the new drawing included. */
  rewrites: LinkRewrite[]
  /**
   * The links to a part of the drawing, such as `Plan#^frame=a1`, which Rocky
   * cannot show: they go on leading to the drawing. `note` is the note or
   * spreadsheet with the link.
   */
  parts: { note: string; target: string }[]
}

/**
 * How strictly note names must be unique: `warn` allows a name in use
 * elsewhere and flags the notes sharing it; `block` refuses it with
 * `DuplicateName`.
 */
export type NameCollisions = "warn" | "block"

/**
 * The workspace settings: the open vault's preferences, stored in
 * `.rocky/settings.json`. A new setting is a new key here and on
 * `rocky_core::Settings`.
 */
export type WorkspaceSettings = {
  /** Ignore patterns: globs kept out of the tree, beyond `.rocky/` and `.git/`. */
  ignore: string[]
  /** What creating or renaming a note to a name in use elsewhere does. */
  noteNameCollisions: NameCollisions
  /** The form a new link's target takes (ADR-0021). */
  linkTarget: LinkTargetStyle
  /** Typing `[[` opens the link picker, as an Obsidian habit (ADR-0021). */
  doubleBracket: boolean
  /** Names of the enabled CSS files in `.rocky/snippets/` (issue #72). */
  snippets: string[]
  /** Ids of the plugins enabled in this vault; Image is on by default. */
  enabledPlugins: string[]
  /**
   * Whether the vault allows third-party plugins from `.rocky/plugins/`
   * (ADR-0029, issue #91). Off by default; each plugin is then still off
   * until it is in `enabledPlugins`. The core always sends it; an absent key
   * means off.
   */
  allowThirdPartyPlugins?: boolean
  /**
   * The id of the note type "New note" creates (issue #98): `typst` by
   * default, or `markdown` while the Markdown plugin is on.
   */
  defaultNoteType?: string
  /** The syntax the link picker writes in a Markdown note (ADR-0031). */
  "markdown.links"?: MarkdownLinks
  /**
   * Whether the file tree lists hidden files: those whose name, or that of a
   * folder they are in, starts with a dot. Off by default.
   */
  showHiddenFiles?: boolean
  /**
   * Whether search, quick open and the link picker offer hidden files. Off by
   * default.
   */
  includeHiddenInSearch?: boolean
  /**
   * The folder whose files new ones can be made from, from the vault's root:
   * `Templates` by default, none when it is blank.
   */
  "templates.folder"?: string
  /** The languages notes are checked in, as BCP 47 tags; none by default. */
  "spelling.languages"?: string[]
  /**
   * The shortcuts the user chose, by command id and in plugin key syntax; null
   * for a command whose shortcut the user removed.
   */
  shortcuts?: Record<string, string | null>
  /** Shortcuts chosen in an earlier version; those in `shortcuts` win. */
  sidebarShortcuts?: Record<string, string>
  /** Keys this version of Rocky does not know, kept as they are. */
  [key: string]: unknown
}

/**
 * The form a new link's target takes (ADR-0021): the shortest target by
 * default, a vault-root path or a path relative to the linking note.
 */
export type MarkdownLinks = "wikilink" | "markdown"

export type LinkTargetStyle = "shortest" | "vault-root" | "relative"

/** One folder of `.rocky/plugins/` (issue #91). */
export type PluginFolder = {
  /** The folder's name, which is the plugin's id. */
  id: string
  /** The text of its `rocky-plugin.json`; null when the folder has none. */
  manifest: string | null
}

/** One user-written CSS file from `.rocky/snippets/` (issue #72). */
export type Snippet = {
  /** The CSS file's name, such as `wide.css`. */
  name: string
  /** The file's CSS, as written. */
  css: string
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
  "icon",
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
 * What a link target points at. `path` and `candidates` are
 * vault-relative; `heading` is the heading the `#fragment` matched — its
 * label first, then its text — or null when the fragment matches none
 * (issue #63).
 */
export type LinkResolution =
  | { status: "resolved"; path: string; heading: Heading | null }
  | { status: "missing"; heading: Heading | null }
  | { status: "ambiguous"; candidates: string[]; heading: Heading | null }

/** A note and the names it can be found by. */
export type NoteSummary = {
  path: string
  /** Its `title` property; null when it has none. */
  title: string | null
  aliases: string[]
}

/** What a property key holds in the whole vault. */
export type PropertyType =
  | "checkbox"
  | "date"
  | "datetime"
  | "list"
  | "number"
  | "text"

/** When a property is hidden: always, or while it is empty. */
export type PropertyHiding = "always" | "empty"

/**
 * What is known of a property key: its type and when it is hidden. The first there is of `chosen`,
 * `obsidian` and `used` is the key's.
 */
export type PropertyTypes = {
  key: string
  /** How many notes have the key, whatever it holds. */
  notes: number
  /** The one the user chose. */
  chosen?: PropertyType
  /** The one it has in Obsidian. */
  obsidian?: PropertyType
  /** The one most notes use. None when all they hold is empty or nested. */
  used?: PropertyType
  /** When the user hides it. None when it always shows. */
  hidden?: PropertyHiding
}

/** A property key that notes use. */
export type PropertyUse = {
  key: string
  /** How many notes have it, whatever it holds. */
  notes: number
  /**
   * Its values and the items of its lists, as text, the most used first.
   * Those that do not fit in a field are left out.
   */
  values: { value: string; notes: number }[]
}

/** A note whose content matches a full-text search (issue #71). */
export type SearchResult = {
  /** The matching note's vault-relative path. */
  path: string
  /** Every line containing the query, in source order. */
  matches: SearchMatch[]
}

/** One line of context for a full-text search match. */
export type SearchMatch = {
  /**
   * The one-based page, for a file whose text a plugin extracted (a PDF,
   * issue #94); absent for a note.
   */
  page?: number
  /** The line's one-based number in the note, or in its page. */
  line: number
  /** The complete matching line, with its original casing. */
  context: string
}

/**
 * A heading in a note: its text, its position in the note's text (UTF-16
 * code units, the unit the editor positions are in), and, when it has one,
 * its Typst label — the `intro` of `= Introduction <intro>`, without the
 * angle brackets (issues #63, #65). A new link to it uses its label when it
 * has one, else its text.
 */
export type Heading = { text: string; offset: number; label: string | null }

/** A cell of a spreadsheet with a link (`Client.sheetBacklinks`). */
export type SheetBacklink = {
  /** The spreadsheet. */
  path: string
  /** The name of the cell's sheet; null in a `.csv` file, which has one. */
  sheet: string | null
  /** The cell, or the range that shares the link: `B4`, `B4:C5`. */
  cell: string
}

/** A folder or file that cannot be read (`Client.unreadable`). */
export type Unreadable = {
  path: string
  /**
   * Why, in the storage's own words, `Permission denied (os error 13)`, or what
   * is wrong with a note: `is too large`.
   */
  reason: string
}

/** A spreadsheet or note whose links cannot be read (`Client.unreadLinks`). */
export type UnreadLinks = {
  path: string
  /** Why, to follow its name: `is protected by a password`. */
  reason: string
}

/**
 * A link rewrite a rename or move would make (issue #67): the link in the
 * note at `note` — at its path after the operation — whose target text at
 * `from..to` changes from `oldTarget` to `newTarget`. The range is bytes,
 * as the link extractor reports it: the whole string literal inside the
 * quotes. In a spreadsheet, it is which of its links this is.
 */
export type LinkRewrite = {
  /** The note or spreadsheet holding the link, at its path after the operation. */
  note: string
  /** The byte range of the target inside the note's text: `from..to`. */
  from: number
  to: number
  /** The link's target as written now, unescaped. */
  oldTarget: string
  /** The target that still points at the same note after the operation. */
  newTarget: string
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
  /**
   * Another note has that note name and the workspace settings require
   * note names to be unique.
   */
  | "DuplicateName"
  | "UnknownNoteType"
  /** A template can't be filled in; the message says where and why. */
  | "InvalidTemplate"
  /** Links that should follow a rename or move were left as they are. */
  | "LinksNotUpdated"
  /** The properties cannot be written into the note. */
  | "InvalidProperties"
  /** Not one word, to add to the user's own. */
  | "InvalidWord"
  /** The user did not let Rocky reach the vault's folder. */
  | "PermissionDenied"
  /**
   * The file no longer holds what a save was made on: `FileChangedError`, for a
   * save of text.
   */
  | "Changed"
  /** The storage behind the vault failed. */
  | "Storage"
  /**
   * The server gave no answer. It may have done what it was asked all the
   * same.
   */
  | "Unreachable"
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

/** A save was not made: the file no longer holds the text it was made on. */
export class FileChangedError extends ClientError {
  /** What the file holds now. */
  readonly text: string

  constructor(text: string) {
    super("Changed", "The file changed since it was read")
    this.name = "FileChangedError"
    this.text = text
  }
}

/**
 * What a terminal tab needs from a shell (issue #99): a shell in a
 * pseudo-terminal, started in a folder of the open vault. Only the desktop
 * shell provides it (`@rocky/client/tauri`); no transport for the web, a
 * server vault or Android does.
 */
export interface TerminalHost {
  /**
   * Starts the user's shell in `cwd` (vault-relative; the vault root when
   * empty, outside the vault or missing) at the given size in characters.
   */
  open(options: TerminalOptions): Promise<TerminalSession>
  /**
   * Takes the terminal `id`, which another of the app's windows released, to
   * this one. The listener gets what it printed since.
   */
  take(id: number, listener: TerminalListener): Promise<TerminalSession>
}

export type TerminalListener = {
  /**
   * Receives everything the shell prints, as raw bytes in order (a character
   * can be split between two calls).
   */
  onData(bytes: Uint8Array): void
  /**
   * Receives the shell's exit code once, when it ended (null when a signal
   * ended it).
   */
  onExit(code: number | null): void
}

export type TerminalOptions = TerminalListener & {
  cwd?: string
  cols: number
  rows: number
}

/** One running shell. */
export interface TerminalSession {
  /** Its name among all the app's terminals. */
  readonly id: number
  /** Sends keystrokes or pasted text to the shell. */
  write(data: string): Promise<void>
  /** Tells the shell the terminal is now `cols` by `rows` characters. */
  resize(cols: number, rows: number): Promise<void>
  /**
   * Lets go of the terminal, for a window of the app to `take`. Resolves once
   * `onData` got all that it will; what the shell prints later waits. Rejects
   * when the shell ended.
   */
  release(): Promise<void>
  /** Ends the shell. Safe to call after it exited. */
  close(): Promise<void>
}

/** What a template's script is told, as JSON on its standard input. */
export type ScriptInput = {
  /** The name of the file that the template is for. */
  title: string
  /** The folder it is in, "" for the vault's root. */
  folder: string
  path: string
  /** The id of its document type, such as `markdown`. */
  type: string
  today: string
  /** The user's local time, `2026-12-24T14:30:05`. */
  now: string
}

/** Something a template's script asks the user, with the answer in text. */
export type ScriptQuestion = {
  question: string
  /** The answer there is to begin with. */
  default?: string
  /** The only answers there are; the `default` is one of them. */
  options?: string[]
}

export type ScriptOutcome =
  /** The JSON object it printed, for `createFromTemplate`. */
  | { status: "values"; values: string }
  /**
   * It did not run: the user has not approved the text it has now on this
   * device. `approve` takes the `approval`, once they were shown the `text`.
   */
  | { status: "ask"; text: string; approval: string; program: string }
  | { status: "cancelled" }

/**
 * Runs the scripts of templates (ADR-0042), programs next to a template in the
 * open vault. Only the desktop shell provides it (`@rocky/client/tauri`).
 */
export interface TemplateScriptHost {
  /** The command that runs the scripts of each extension (`.js`), kept on this
   * device. */
  commands(): Promise<Record<string, string>>
  setCommands(commands: Record<string, string>): Promise<void>
  /**
   * Runs the script at `script`; the outcome fails with why it gave nothing.
   * `onQuestion` hears what it asks the user, one question at a time: it waits
   * until `answer` is called or the run is cancelled. `signal` aborts when the
   * script no longer waits for the answer.
   */
  run(
    script: string,
    input: ScriptInput,
    onQuestion: (
      question: ScriptQuestion,
      answer: (text: string) => Promise<void>,
      signal: AbortSignal,
    ) => void,
  ): { outcome: Promise<ScriptOutcome>; cancel(): Promise<void> }
  approve(approval: string): Promise<void>
}
