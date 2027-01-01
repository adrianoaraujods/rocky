//! `rocky-core` for the web (ADR-0016): a [`Vault`] class for a Web Worker,
//! over any storage backend written in JS (`StorageBackend`), such as OPFS or
//! a folder picked with the File System Access API (ADR-0019).
//!
//! Errors reach JS as `Error`s whose `name` is the `rocky_core::Error`
//! variant (`NotFound`, `NotANote`, `InvalidPath`, `InvalidProperties`, `InvalidWord`,
//! `Storage`, `InvalidName`, `AlreadyExists`, `DuplicateName`,
//! `UnknownNoteType`, `InvalidTemplate`, `LinksNotUpdated`).
//!
//! [`read_properties`] and [`write_properties`] read and write a note's
//! properties (ADR-0020) in text the editor holds, without a vault.

mod storage;

use std::cell::RefCell;
use std::rc::Rc;

use js_sys::Promise;
use rocky_core::{
    DocumentType, FolderChanges, HeaderFormat, NoteHeader, NoteInEditor, Properties,
    TemplateValues, Value, VaultPath,
};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;

pub use storage::{JsBackend, JsStorage};

#[wasm_bindgen(typescript_custom_section)]
const TREE_NODE: &str = r#"
/**
 * One node of the vault's tree: a folder, a note or another file. What can be
 * told without them is left out (`TreeNode` in `rocky-core`).
 */
export interface TreeNode {
  /** The file or folder name, with its extension; empty for the root. */
  name: string
  /**
   * Vault-relative, `/`-separated; empty for the root. Absent when it is the
   * name in the node that lists it.
   */
  path?: string
  /** Absent for a file. */
  kind?: "folder" | "note"
  /**
   * True for an extra position, from the settings of the folder that lists it;
   * absent or false at home. A folder's comes without what is in it.
   */
  clone?: boolean
  /** The exact folder holding this clone; absent at home. */
  cloneParent?: string
  /**
   * Why the name of this note or folder breaks the note-name rules (it was
   * made outside Rocky); absent when the name is fine.
   */
  nameProblem?: string
  /**
   * A folder's folder note (`Projects/Projects.typ`), opened when the folder
   * is opened and not listed in `children`.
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
  /** Folders first, then files, each by name ignoring case; absent for none. */
  children?: TreeNode[]
}

/** What changed in the tree since a revision of it (`TreeChanges` in
 * `rocky-core`). */
export interface TreeChanges {
  revision: string
  whole?: TreeNode
  folders: TreeNode[]
}

/**
 * A note made by `createChildNote`, where its parent is now, and the link
 * rewrites its parent's move calls for (see `applyLinkRewrites`).
 */
export interface ChildNote {
  path: string
  parent: string
  rewrites: LinkRewrite[]
  cursor?: number
}

/** A file made by `createFromTemplate`. */
export interface MadeFile {
  path: string
  cursor?: number
}

/** A note as its editor has it, for `insertTemplate`. */
export interface NoteInEditor {
  name: string
  text: string
  from: number
  to: number
}

/** What puts a template in a note. */
export interface TemplateInsertion {
  changes: { from: number; to: number; insert: string }[]
  cursor: number
}

/** The settings of a folder, in its `.rocky.json` (ADR-0043). */
export interface FolderSettings {
  title?: string
  icon?: string
  index?: string
  open?: boolean
  templates: Record<string, string | false>
}

/** What `changeFolderSettings` changes; `null` takes a choice back. */
export interface FolderChanges {
  title?: string | null
  icon?: string | null
  index?: string | null
  open?: boolean | null
  templates?: Record<string, string | false | null>
}

/** A folder's settings and what it has from the folders around it. */
export interface FolderDetails {
  settings: FolderSettings
  inherited: Record<string, { template: string | false; folder: string }>
  problem?: string
}

/** What `convertDrawing` would do, from `drawingConversion`. */
export interface DrawingConversion {
  path: string
  rewrites: LinkRewrite[]
  parts: { note: string; target: string }[]
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const SNIPPET: &str = r#"
/** One user-written CSS file from `.rocky/snippets/` (issue #72). */
export interface Snippet {
  name: string
  css: string
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const PLUGIN_FOLDER: &str = r#"
/** One folder of `.rocky/plugins/` (issue #91). */
export interface PluginFolder {
  id: string
  manifest: string | null
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const SETTINGS: &str = r#"
/** The workspace settings, from `.rocky/settings.json`. */
export interface WorkspaceSettings {
  /** Ignore patterns, beyond `.rocky/` and `.git/`. */
  ignore: string[]
  /** Whether a note name in use elsewhere is allowed (and flagged) or refused. */
  noteNameCollisions: "warn" | "block"
  /** The form a new link's target takes (ADR-0021). */
  linkTarget: "shortest" | "vault-root" | "relative"
  /** Typing `[[` opens the link picker, as an Obsidian habit (ADR-0021). */
  doubleBracket: boolean
  /** Names of the enabled CSS files in `.rocky/snippets/`. */
  snippets: string[]
  /** Ids of the plugins enabled in this vault; Image is on by default. */
  enabledPlugins: string[]
  /** Whether the vault allows third-party plugins from `.rocky/plugins/`. */
  allowThirdPartyPlugins?: boolean
  /** The syntax the link picker writes in a Markdown note (ADR-0031). */
  "markdown.links"?: "wikilink" | "markdown"
  /** Whether the file tree lists hidden files. */
  showHiddenFiles?: boolean
  /** Whether search, quick open and the link picker offer hidden files. */
  includeHiddenInSearch?: boolean
  /** The folder whose files new ones can be made from. */
  "templates.folder"?: string
  /** Keys Rocky does not know are kept as they are. */
  [key: string]: unknown
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const TRASH: &str = r#"
/** A file or folder in the vault's fallback trash. */
export interface TrashEntry {
  /** Where it is now, inside `.rocky/trash/`. */
  path: string
  /** The path it was deleted from, and is restored to. */
  original: string
  kind: "folder" | "note" | "file"
}

/** The vault's trash (ADR-0019). */
export interface Trash {
  /** Whether deletes go to the operating system's trash. */
  system: boolean
  /** What the fallback trash holds, by place in the trash. */
  entries: TrashEntry[]
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const PROPERTIES: &str = r#"
/** A property's value: any YAML value. Mappings keep their order. */
export type PropertyValue =
  | null
  | boolean
  | number
  | string
  | PropertyValue[]
  | { [key: string]: PropertyValue }

/** One property of a note, in header order. */
export interface Property {
  key: string
  value: PropertyValue
}

/** A note's properties, read from its text (ADR-0020). */
export interface NoteProperties {
  /** Every property, reserved or not, in header order. */
  properties: Property[]
  /** The `title` property, when it is text. */
  title: string | null
  /** UTF-16 range of the header, from its first line to its closing line. */
  header: { from: number; to: number } | null
  /** Why the header could not be read in full (UTF-16 range). */
  error: { message: string; from: number; to: number } | null
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const LINK_RESOLUTION: &str = r#"
/**
 * A heading in a note: its text, where it starts as a UTF-16 code unit
 * offset (the unit the editor positions are in), and, when it has one, its
 * Typst label — the `intro` of `= Introduction <intro>`, without the angle
 * brackets (issue #63). A new link to it uses its label when it has one,
 * else its text.
 */
export interface Heading {
  text: string
  offset: number
  label: string | null
}

/** What a link target points at (ADR-0021). */
export type LinkResolution =
  | { status: "resolved"; path: string; heading: Heading | null }
  | { status: "missing"; heading: Heading | null }
  | { status: "ambiguous"; candidates: string[]; heading: Heading | null }
"#;

#[wasm_bindgen(typescript_custom_section)]
const LINK_REWRITE: &str = r#"
/**
 * A link rewrite a rename or move would make (issue #67): the link in the
 * note at `note` — at its path after the operation — whose target text at
 * `from..to` changes from `oldTarget` to `newTarget`. The range is bytes,
 * as the link extractor reports it: the whole string literal inside the
 * quotes.
 */
export interface LinkRewrite {
  /** The note holding the link, at its path after the operation. */
  note: string
  /** The byte range of the target inside the note's text. */
  from: number
  to: number
  /** The link's target as written now, unescaped. */
  oldTarget: string
  /** The target that still points at the same note after the operation. */
  newTarget: string
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const SEARCH: &str = r#"
/** A note whose content matches a full-text search. */
export interface SearchResult {
  /** The matching note's vault-relative path. */
  path: string
  /** Every line containing the query, in source order. */
  matches: SearchMatch[]
}

/** One line of context for a full-text search match. */
export interface SearchMatch {
  /** The one-based page of a file whose text a plugin extracted (issue #94). */
  page?: number
  /** The line's one-based number in the note. */
  line: number
  /** The complete matching line, with its original casing. */
  context: string
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const NOTE_SUMMARY: &str = r#"
/** A note and the names it can be found by. */
export interface NoteSummary {
  path: string
  /** Its `title` property; null when it has none. */
  title: string | null
  aliases: string[]
}

/** A property key that notes use. */
export interface PropertyUse {
  key: string
  /** How many notes have it, whatever it holds. */
  notes: number
  /** Its values and the items of its lists, as text, the most used first. */
  values: { value: string; notes: number }[]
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
export interface PropertyTypes {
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

/** A cell of a spreadsheet with a link. */
export interface SheetBacklink {
  path: string;
  sheet: string | null;
  cell: string;
}

/** A folder or file that could not be read. */
export interface Unreadable {
  path: string;
  reason: string;
}

/** A spreadsheet or note whose links could not be read. */
export interface UnreadLinks {
  path: string;
  reason: string;
}
"#;

#[wasm_bindgen(typescript_custom_section)]
const VAULT_DELTA: &str = r#"
/** What an index sweep found changed outside Rocky (issue #60): paths,
 * never file bytes. */
export interface VaultDelta {
  /** Paths storage holds but the index did not: created outside Rocky. */
  added: string[]
  /** Paths the index held but storage no longer does; a deleted folder is
   * listed with everything inside it. */
  removed: string[]
  /** Paths whose content changed outside Rocky. */
  changed: string[]
}

/** What one step of the watcher's sweep came to. */
export interface SweepStep {
  /** Whether the sweep is over, rather than having more steps. */
  done: boolean
  /** What changed outside Rocky, once the sweep is over; absent when nothing
   * did. */
  delta?: VaultDelta
}
"#;

#[derive(Serialize, Deserialize)]
struct Entry {
    key: String,
    value: Value,
}

#[derive(Serialize)]
struct Range16 {
    from: usize,
    to: usize,
}

#[derive(Serialize)]
struct ErrorAt {
    message: String,
    from: usize,
    to: usize,
}

#[derive(Serialize)]
struct NoteProperties {
    properties: Vec<Entry>,
    title: Option<String>,
    header: Option<Range16>,
    error: Option<ErrorAt>,
}

/// A [`rocky_core::LinkRewrite`] over the wire (issue #67): camelCase, with
/// the byte range as `from`/`to`, the shape `@rocky/client` expects.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkRewriteDto {
    note: String,
    from: usize,
    to: usize,
    old_target: String,
    new_target: String,
}

impl LinkRewriteDto {
    fn out(rewrite: &rocky_core::LinkRewrite) -> Self {
        Self {
            note: rewrite.note.as_str().to_owned(),
            from: rewrite.range.start,
            to: rewrite.range.end,
            old_target: rewrite.old_target.clone(),
            new_target: rewrite.new_target.clone(),
        }
    }

    fn into_core(self) -> Result<rocky_core::LinkRewrite, JsValue> {
        Ok(rocky_core::LinkRewrite {
            note: VaultPath::new(&self.note).map_err(to_js)?,
            range: self.from..self.to,
            old_target: self.old_target,
            new_target: self.new_target,
        })
    }
}

/// A [`rocky_core::ChildNote`] over the wire.
#[derive(Serialize)]
struct ChildNoteDto {
    path: String,
    parent: String,
    rewrites: Vec<LinkRewriteDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor: Option<usize>,
}

impl From<rocky_core::ChildNote> for ChildNoteDto {
    fn from(child: rocky_core::ChildNote) -> Self {
        Self {
            path: child.path.to_string(),
            parent: child.parent.to_string(),
            rewrites: child.rewrites.iter().map(LinkRewriteDto::out).collect(),
            cursor: child.cursor,
        }
    }
}

/// A [`rocky_core::DrawingConversion`] over the wire.
#[derive(Serialize)]
struct DrawingConversionDto {
    path: String,
    rewrites: Vec<LinkRewriteDto>,
    parts: Vec<rocky_core::PartLink>,
}

impl From<rocky_core::DrawingConversion> for DrawingConversionDto {
    fn from(conversion: rocky_core::DrawingConversion) -> Self {
        Self {
            path: conversion.path.to_string(),
            rewrites: conversion
                .rewrites
                .iter()
                .map(LinkRewriteDto::out)
                .collect(),
            parts: conversion.parts,
        }
    }
}

/// The targets of the links in a Markdown note's `text`, in source order. The app's
/// tests compare them with the links the live preview draws.
#[wasm_bindgen(js_name = markdownLinkTargets)]
pub fn markdown_link_targets(text: &str) -> Vec<String> {
    rocky_core::extract_markdown_links(text)
        .into_iter()
        .map(|link| link.target)
        .collect()
}

/// The properties in the `text` of a note of `document_type`, Typst unless given.
#[wasm_bindgen(js_name = readProperties, unchecked_return_type = "NoteProperties")]
pub fn read_properties(
    text: &str,
    #[wasm_bindgen(js_name = documentType)] document_type: Option<String>,
) -> Result<JsValue, JsValue> {
    let header = NoteHeader::parse_as(text, header_format(document_type));
    let utf16 = |byte: usize| text[..byte].encode_utf16().count();
    let read = NoteProperties {
        title: header.properties().title().map(str::to_owned),
        header: header.range().map(|range| Range16 {
            from: utf16(range.start),
            to: utf16(range.end),
        }),
        error: header.error().map(|error| ErrorAt {
            message: error.message.clone(),
            from: utf16(error.range.start),
            to: utf16(error.range.end),
        }),
        properties: header
            .properties()
            .entries()
            .map(|(key, value)| Entry {
                key: key.to_owned(),
                value: value.clone(),
            })
            .collect(),
    };
    read.serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .map_err(JsValue::from)
}

/// `text` with its properties replaced by `properties` (see
/// `rocky_core::Properties::write_to`).
#[wasm_bindgen(js_name = writeProperties)]
pub fn write_properties(
    text: &str,
    #[wasm_bindgen(unchecked_param_type = "Property[]")] properties: JsValue,
    #[wasm_bindgen(js_name = documentType)] document_type: Option<String>,
) -> Result<String, JsValue> {
    let entries: Vec<Entry> = serde_wasm_bindgen::from_value(properties).map_err(|error| {
        named_error("InvalidProperties", &format!("invalid properties: {error}"))
    })?;
    Properties::from_entries(entries.into_iter().map(|entry| (entry.key, entry.value)))
        .write_as(text, header_format(document_type))
        .map_err(to_js)
}

/// Where a note of `document_type` keeps its properties.
fn header_format(document_type: Option<String>) -> HeaderFormat {
    document_type.map_or(HeaderFormat::Typst, |id| {
        HeaderFormat::of(&DocumentType::new(id))
    })
}

/// When `call`, a method of `@rocky/client`, gets its turn while a vault's notes
/// are still being read: see `rocky_core::Turn`.
#[wasm_bindgen(js_name = turnOf, unchecked_return_type = "\"files\" | \"notes\" | \"changes\"")]
pub fn turn_of(call: &str) -> String {
    match rocky_core::Turn::of(call) {
        rocky_core::Turn::Files => "files",
        rocky_core::Turn::Notes => "notes",
        rocky_core::Turn::Changes => "changes",
    }
    .to_owned()
}

/// An open vault. Calls must not overlap: await each one before the next
/// (the worker queues them). An overlapping call fails with `Busy`.
#[wasm_bindgen]
pub struct Vault {
    inner: Rc<RefCell<rocky_core::Vault<JsStorage>>>,
}

// A call holds its borrow across the storage awaits on purpose: the borrow
// is taken with `try_borrow*`, so an overlapping call fails with `Busy`
// instead of panicking.
#[allow(clippy::await_holding_refcell_ref)]
#[wasm_bindgen]
impl Vault {
    /// Opens the vault kept in `backend` and lists it. Its notes are yet to be
    /// read: until `sweepStep` is done for the first time, only the tree,
    /// reading, writing and creating files, and what is in `.rocky/` can be
    /// relied on (see `rocky_core::Vault::open_listed`).
    pub async fn open(backend: JsBackend) -> Result<Vault, JsValue> {
        let vault = rocky_core::Vault::open_listed(JsStorage::new(backend))
            .await
            .map_err(to_js)?;
        Ok(Self {
            inner: Rc::new(RefCell::new(vault)),
        })
    }

    /// The vault's folder tree, rooted at the vault root: what changed in it
    /// since the revision `since`, or all of it.
    #[wasm_bindgen(unchecked_return_type = "TreeChanges")]
    pub fn tree(&self, since: Option<String>) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.tree_since(since.as_deref())).map_err(JsValue::from)
    }

    /// The workspace settings.
    #[wasm_bindgen(unchecked_return_type = "WorkspaceSettings")]
    pub fn settings(&self) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        vault
            .settings()
            .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
            .map_err(JsValue::from)
    }

    /// Whether the vault has saved settings (`.rocky/settings.json`); a vault
    /// without them is being opened for the first time (issue #106).
    #[wasm_bindgen(js_name = hasSettings)]
    pub fn has_settings(&self) -> Result<bool, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        Ok(vault.has_settings())
    }

    /// Saves and applies the workspace settings.
    #[wasm_bindgen(js_name = writeSettings, unchecked_return_type = "Promise<void>")]
    pub fn write_settings(
        &self,
        #[wasm_bindgen(unchecked_param_type = "WorkspaceSettings")] settings: JsValue,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let settings: rocky_core::Settings =
                serde_wasm_bindgen::from_value(settings).map_err(|error| {
                    named_error("InvalidSettings", &format!("invalid settings: {error}"))
                })?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.write_settings(settings).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// The CSS files in `.rocky/snippets/`, sorted by name (issue #72).
    #[wasm_bindgen(js_name = listSnippets, unchecked_return_type = "Promise<Snippet[]>")]
    pub fn list_snippets(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            serde_wasm_bindgen::to_value(&vault.list_snippets().await.map_err(to_js)?)
                .map_err(JsValue::from)
        })
    }

    /// The folders in `.rocky/plugins/` (issue #91); empty until the vault
    /// allows third-party plugins.
    #[wasm_bindgen(js_name = listPlugins, unchecked_return_type = "Promise<PluginFolder[]>")]
    pub fn list_plugins(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            serde_wasm_bindgen::to_value(&vault.list_plugins().await.map_err(to_js)?)
                .map_err(JsValue::from)
        })
    }

    /// The text of a file in a third-party plugin's folder (issue #91), or
    /// null.
    #[wasm_bindgen(js_name = readPluginFile, unchecked_return_type = "Promise<string | null>")]
    pub fn read_plugin_file(&self, id: String, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            Ok(
                match vault.read_plugin_file(&id, &path).await.map_err(to_js)? {
                    Some(text) => JsValue::from_str(&text),
                    None => JsValue::NULL,
                },
            )
        })
    }

    /// The window layout kept in `.rocky/layout.json` (issue #87), if any.
    #[wasm_bindgen(js_name = readLayout, unchecked_return_type = "Promise<string | null>")]
    pub fn read_layout(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            Ok(match vault.read_layout().await.map_err(to_js)? {
                Some(text) => JsValue::from_str(&text),
                None => JsValue::NULL,
            })
        })
    }

    /// Saves the window layout in `.rocky/layout.json`.
    #[wasm_bindgen(js_name = writeLayout, unchecked_return_type = "Promise<void>")]
    pub fn write_layout(&self, layout: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            vault.write_layout(&layout).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// The text of the note at `path`.
    #[wasm_bindgen(js_name = readNote, unchecked_return_type = "Promise<string>")]
    pub fn read_note(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            vault
                .read_note(&path)
                .await
                .map(JsValue::from)
                .map_err(to_js)
        })
    }

    /// Saves `text` as the note at `path`, creating it when needed.
    #[wasm_bindgen(js_name = writeNote, unchecked_return_type = "Promise<void>")]
    pub fn write_note(&self, path: String, text: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.write_note(&path, &text).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Saves `text` as the existing file at `path` (issue #92): code and other
    /// text files. Never creates the file.
    #[wasm_bindgen(js_name = writeFile, unchecked_return_type = "Promise<void>")]
    pub fn write_file(&self, path: String, text: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.write_text(&path, &text).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Saves `bytes` as the existing file at `path`: a plugin's binary file,
    /// such as a spreadsheet's `.xlsx`. Never creates the file.
    #[wasm_bindgen(js_name = writeFileBytes, unchecked_return_type = "Promise<void>")]
    pub fn write_file_bytes(&self, path: String, bytes: Vec<u8>) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.write_file(&path, &bytes).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Creates the file `name` (with its extension) in `folder` holding
    /// `text`, for a plugin's own kind of file; resolves to its path. Notes are
    /// created with `createNote`.
    #[wasm_bindgen(js_name = createFile, unchecked_return_type = "Promise<string>")]
    pub fn create_file(&self, folder: String, name: String, text: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let path = vault
                .create_file(&folder, &name, text.as_bytes())
                .await
                .map_err(to_js)?;
            Ok(JsValue::from_str(path.as_str()))
        })
    }

    /// Copies the note or file at `path` next to it, under the first free
    /// numbered name; resolves to the copy's path.
    #[wasm_bindgen(js_name = copyFile, unchecked_return_type = "Promise<string>")]
    pub fn copy_file(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let copy = vault.copy_file(&path).await.map_err(to_js)?;
            Ok(JsValue::from_str(copy.as_str()))
        })
    }

    /// Creates a file named `name` (without its extension) in `folder` from
    /// the file `template`, its `{{ name }}` marks filled in; `now` is the
    /// user's local time, `2026-12-24T14:30:05`. Resolves to its path and
    /// where the cursor goes.
    #[wasm_bindgen(js_name = createFromTemplate, unchecked_return_type = "Promise<MadeFile>")]
    pub fn create_from_template(
        &self,
        template: String,
        folder: String,
        name: String,
        now: String,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let template = VaultPath::new(&template).map_err(to_js)?;
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let values = TemplateValues::at(&now).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let made = vault.create_from_template(&template, &folder, &name, &values);
            let made = made.await.map_err(to_js)?;
            serde_wasm_bindgen::to_value(&made).map_err(JsValue::from)
        })
    }

    /// What puts the note `template` in `note`, which is being edited; `now` as
    /// for `createFromTemplate`. It changes nothing.
    #[wasm_bindgen(js_name = insertTemplate, unchecked_return_type = "Promise<TemplateInsertion>")]
    pub fn insert_template(
        &self,
        template: String,
        #[wasm_bindgen(unchecked_param_type = "NoteInEditor")] note: JsValue,
        now: String,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let template = VaultPath::new(&template).map_err(to_js)?;
            let note: NoteInEditor = serde_wasm_bindgen::from_value(note)?;
            let values = TemplateValues::at(&now).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let insertion = vault.insert_template(&template, &note, &values).await;
            serde_wasm_bindgen::to_value(&insertion.map_err(to_js)?).map_err(JsValue::from)
        })
    }

    /// The template for a new note of `document_type`, or of the vault's default
    /// type, in the folder at `place` or inside the note there, by the folders'
    /// settings (ADR-0043); resolves to null when there is none.
    #[wasm_bindgen(js_name = newNoteTemplate, unchecked_return_type = "Promise<string | null>")]
    pub fn new_note_template(&self, place: String, document_type: Option<String>) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let place = VaultPath::new(&place).map_err(to_js)?;
            let of = document_type.map(DocumentType::new);
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let template = vault.new_note_template(&place, of.as_ref()).await;
            Ok(match template.map_err(to_js)? {
                Some(template) => JsValue::from_str(template.as_str()),
                None => JsValue::NULL,
            })
        })
    }

    /// The settings of `folder` (ADR-0043), as its file is now.
    #[wasm_bindgen(js_name = folderSettings, unchecked_return_type = "Promise<FolderDetails>")]
    pub fn folder_settings(&self, folder: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let details = vault.folder_settings(&folder).await.map_err(to_js)?;
            details
                .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
                .map_err(JsValue::from)
        })
    }

    /// Changes the settings of `folder` and leaves the rest of its file as it
    /// is.
    #[wasm_bindgen(js_name = changeFolderSettings, unchecked_return_type = "Promise<void>")]
    pub fn change_folder_settings(
        &self,
        folder: String,
        #[wasm_bindgen(unchecked_param_type = "FolderChanges")] changes: JsValue,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let changes: FolderChanges =
                serde_wasm_bindgen::from_value(changes).map_err(|error| {
                    named_error("Storage", &format!("not a folder's settings: {error}"))
                })?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let changed = vault.change_folder_settings(&folder, &changes);
            changed.await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Creates an empty note named `name` (without its extension) in
    /// `folder`, of the note type with id `document_type` or the vault's
    /// default; resolves to its path.
    #[wasm_bindgen(js_name = createNote, unchecked_return_type = "Promise<string>")]
    pub fn create_note(
        &self,
        folder: String,
        name: String,
        document_type: Option<String>,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let path = match document_type {
                Some(id) => {
                    vault
                        .create_note_of(&folder, &name, &rocky_core::DocumentType::new(id))
                        .await
                }
                None => vault.create_note(&folder, &name).await,
            }
            .map_err(to_js)?;
            Ok(JsValue::from(path.as_str()))
        })
    }

    /// Creates an empty folder named `name` in `folder`; resolves to its
    /// path.
    #[wasm_bindgen(js_name = createFolder, unchecked_return_type = "Promise<string>")]
    pub fn create_folder(&self, folder: String, name: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let path = vault.create_folder(&folder, &name).await.map_err(to_js)?;
            Ok(JsValue::from(path.as_str()))
        })
    }

    /// Renames a note, file or folder, returning its new path. Notes and files
    /// take a name without their extension.
    #[wasm_bindgen(unchecked_return_type = "Promise<string>")]
    pub fn rename(&self, path: String, name: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let renamed = vault.rename(&path, &name).await.map_err(to_js)?;
            Ok(JsValue::from(renamed.as_str()))
        })
    }

    /// Moves the note, file or folder at `path` into `folder`; resolves to
    /// its new path.
    #[wasm_bindgen(js_name = moveTo, unchecked_return_type = "Promise<string>")]
    pub fn move_to(&self, path: String, folder: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let moved = vault.move_to(&path, &folder).await.map_err(to_js)?;
            Ok(JsValue::from(moved.as_str()))
        })
    }

    /// Creates an empty note named `name` as a child of `parent`, a folder
    /// or any note (a plain note `X.typ` first becomes `X/X.typ`); resolves
    /// to the new note, where the parent is now and the link rewrites its
    /// move calls for. With `template`, the note is made from that as
    /// `createFromTemplate` does with `now`.
    #[wasm_bindgen(js_name = createChildNote, unchecked_return_type = "Promise<ChildNote>")]
    pub fn create_child_note(
        &self,
        parent: String,
        name: String,
        template: Option<String>,
        now: Option<String>,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let parent = VaultPath::new(&parent).map_err(to_js)?;
            let template = match template {
                Some(template) => Some((
                    VaultPath::new(&template).map_err(to_js)?,
                    TemplateValues::at(&now.unwrap_or_default()).map_err(to_js)?,
                )),
                None => None,
            };
            let template = template.as_ref().map(|(path, values)| (path, values));
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let child = vault
                .create_child_note_from(&parent, &name, template)
                .await
                .map_err(to_js)?;
            serde_wasm_bindgen::to_value(&ChildNoteDto::from(child)).map_err(JsValue::from)
        })
    }

    /// What converting the Obsidian drawing at `path` to `drawing`, the text
    /// of an `.excalidraw` file, would do (ADR-0038).
    #[wasm_bindgen(js_name = drawingConversion, unchecked_return_type = "Promise<DrawingConversion>")]
    pub fn drawing_conversion(&self, path: String, drawing: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let conversion = vault
                .drawing_conversion(&path, &drawing)
                .await
                .map_err(to_js)?;
            serde_wasm_bindgen::to_value(&DrawingConversionDto::from(conversion))
                .map_err(JsValue::from)
        })
    }

    /// Converts the Obsidian drawing at `path`, whose content hash is `hash`,
    /// to `drawing`; resolves to the new file's path.
    #[wasm_bindgen(js_name = convertDrawing, unchecked_return_type = "Promise<string>")]
    pub fn convert_drawing(&self, path: String, hash: String, drawing: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let made = vault
                .convert_drawing(&path, &hash, &drawing)
                .await
                .map_err(to_js)?;
            Ok(JsValue::from(made.as_str()))
        })
    }

    /// Moves the note, file or folder at `path` to the trash.
    #[wasm_bindgen(unchecked_return_type = "Promise<void>")]
    pub fn trash(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.trash(&path).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Shows what is at `path` in the folder or note at `place` too. A plain note
    /// becomes a folder note first: see [`ChildNote`].
    #[wasm_bindgen(js_name = addClone, unchecked_return_type = "Promise<ChildNote>")]
    pub fn add_clone(&self, path: String, place: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let place = VaultPath::new(&place).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let child = vault.add_clone(&path, &place).await.map_err(to_js)?;
            serde_wasm_bindgen::to_value(&ChildNoteDto::from(child)).map_err(JsValue::from)
        })
    }

    /// Removes the clone position of what is at `path` under `parent`, from that
    /// folder's settings; the file and its other positions stay.
    #[wasm_bindgen(js_name = removeClone, unchecked_return_type = "Promise<void>")]
    pub fn remove_clone(&self, path: String, parent: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let parent = VaultPath::new(&parent).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.remove_clone(&path, &parent).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// The vault's trash: whether deletes go to a system trash, and what
    /// the fallback trash holds.
    #[wasm_bindgen(unchecked_return_type = "Promise<Trash>")]
    pub fn trashed(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let trash = Trash {
                system: vault.uses_system_trash(),
                entries: vault.trashed().await.map_err(to_js)?,
            };
            serde_wasm_bindgen::to_value(&trash).map_err(JsValue::from)
        })
    }

    /// Moves the fallback-trash entry at `path` back to its original path;
    /// resolves to that path.
    #[wasm_bindgen(unchecked_return_type = "Promise<string>")]
    pub fn restore(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let restored = vault.restore(&path).await.map_err(to_js)?;
            Ok(JsValue::from(restored.as_str()))
        })
    }

    /// Does the next small part of the watcher's sweep (issue #60), which
    /// reconciles the index with storage. Resolves to a `SweepStep`: whether
    /// the sweep is over and, if so, what changed outside Rocky since the
    /// index was last in step. Other calls can run between two steps. Fails
    /// with `Busy` when another call is running.
    #[wasm_bindgen(js_name = sweepStep, unchecked_return_type = "Promise<SweepStep>")]
    pub fn sweep_step(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let step = match vault.sweep_step().await.map_err(to_js)? {
                rocky_core::SweepStep::More => SweepStep::default(),
                rocky_core::SweepStep::Done(delta) => SweepStep { done: true, delta },
            };
            serde_wasm_bindgen::to_value(&step).map_err(JsValue::from)
        })
    }
}

#[derive(Default, Serialize)]
struct SweepStep {
    done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    delta: Option<rocky_core::IndexDelta>,
}

#[derive(Serialize)]
struct Trash {
    system: bool,
    entries: Vec<rocky_core::TrashEntry>,
}

// A call holds its borrow across the storage awaits on purpose: the borrow
// is taken with `try_borrow*`, so an overlapping call fails with `Busy`
// instead of panicking.
#[allow(clippy::await_holding_refcell_ref)]
#[wasm_bindgen]
impl Vault {
    /// What the link `target`, written in the
    /// note at `from`, points at.
    #[wasm_bindgen(js_name = resolveLink, unchecked_return_type = "LinkResolution")]
    pub fn resolve_link(&self, from: String, target: String) -> Result<JsValue, JsValue> {
        let from = VaultPath::new(&from).map_err(to_js)?;
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        vault
            .resolve_link(&from, &target)
            .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
            .map_err(JsValue::from)
    }

    /// The target a new link to `path`, written in the note at `from`, should
    /// carry, in the workspace setting's style (ADR-0021).
    #[wasm_bindgen(js_name = linkTarget)]
    pub fn link_target(&self, from: String, path: String) -> Result<String, JsValue> {
        let from = VaultPath::new(&from).map_err(to_js)?;
        let path = VaultPath::new(&path).map_err(to_js)?;
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        Ok(vault.link_target(&from, &path))
    }

    /// The headings in the note at `path`: each `=` heading, with its text
    /// and, when it has one, its Typst label (issue #63). Empty for a note
    /// without headings, and for anything that is not a note or not there.
    #[wasm_bindgen(js_name = noteHeadings, unchecked_return_type = "Heading[]")]
    pub fn note_headings(&self, path: String) -> Result<JsValue, JsValue> {
        let path = VaultPath::new(&path).map_err(to_js)?;
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.note_headings(&path)).map_err(JsValue::from)
    }

    /// Searches every note's content for `query`, case-insensitively
    /// (issue #71). Matching notes carry each matching line as context.
    #[wasm_bindgen(js_name = search, unchecked_return_type = "Promise<SearchResult[]>")]
    pub fn search(&self, query: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            serde_wasm_bindgen::to_value(&vault.search(&query).await.map_err(to_js)?)
                .map_err(JsValue::from)
        })
    }

    /// The files of `documentType` whose text a plugin has yet to extract for
    /// search, or whose file changed since (issue #94).
    #[wasm_bindgen(js_name = pendingText, unchecked_return_type = "string[]")]
    pub fn pending_text(&self, document_type: String) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.pending_text(&document_type)).map_err(JsValue::from)
    }

    /// What tells the content the file at `path` has now from any other, for
    /// `setText`; undefined when there is no such file.
    #[wasm_bindgen(js_name = contentHash, unchecked_return_type = "Promise<string | undefined>")]
    pub fn content_hash(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let hash = vault.content_hash(&path).await.map_err(to_js)?;
            Ok(hash.map_or(JsValue::UNDEFINED, JsValue::from))
        })
    }

    /// Keeps `pages` as the searchable text of the file at `path` (issue
    /// #94), one entry per page, extracted from the content with `hash`.
    #[wasm_bindgen(js_name = setText, unchecked_return_type = "Promise<void>")]
    pub fn set_text(&self, path: String, pages: Vec<String>, hash: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.set_text(&path, pages, &hash).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Drops everything extracted for `documentType` (issue #94).
    #[wasm_bindgen(js_name = clearText, unchecked_return_type = "Promise<void>")]
    pub fn clear_text(&self, document_type: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.clear_text(&document_type).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Every note with its title and aliases, sorted by path, from the index.
    #[wasm_bindgen(js_name = listNotes, unchecked_return_type = "NoteSummary[]")]
    pub fn list_notes(&self) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        vault
            .list_notes()
            .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
            .map_err(JsValue::from)
    }

    /// Each property key with its values and how many notes use them, the most
    /// used first, from the index.
    #[wasm_bindgen(js_name = listProperties, unchecked_return_type = "PropertyUse[]")]
    pub fn list_properties(&self) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        vault
            .list_properties()
            .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
            .map_err(JsValue::from)
    }

    /// The type of each property key that a note uses or that has one, but for
    /// reserved keys, and when each is hidden.
    #[wasm_bindgen(js_name = propertyTypes, unchecked_return_type = "Promise<PropertyTypes[]>")]
    pub fn property_types(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let vault = inner.try_borrow().map_err(|_| busy())?;
            vault
                .property_types()
                .await
                .map_err(to_js)?
                .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
                .map_err(JsValue::from)
        })
    }

    /// Chooses the type of the property `key` for every note; `null` leaves it
    /// to what the notes use.
    #[wasm_bindgen(js_name = setPropertyType, unchecked_return_type = "Promise<void>")]
    pub fn set_property_type(
        &self,
        key: String,
        #[wasm_bindgen(js_name = type, unchecked_param_type = "PropertyType | null")]
        chosen: JsValue,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let chosen = serde_wasm_bindgen::from_value(chosen).map_err(|error| {
                named_error(
                    "InvalidProperties",
                    &format!("not a property type: {error}"),
                )
            })?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.set_property_type(&key, chosen).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Hides the property `key` in every note; `null` shows it.
    #[wasm_bindgen(js_name = setPropertyHidden, unchecked_return_type = "Promise<void>")]
    pub fn set_property_hidden(
        &self,
        key: String,
        #[wasm_bindgen(unchecked_param_type = "PropertyHiding | null")] hidden: JsValue,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let hidden = serde_wasm_bindgen::from_value(hidden).map_err(|error| {
                named_error(
                    "InvalidProperties",
                    &format!("not a way to hide a property: {error}"),
                )
            })?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault
                .set_property_hidden(&key, hidden)
                .await
                .map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// The words the user added to the vault's spelling (issue #163), from
    /// `.rocky/dictionary.txt`.
    #[wasm_bindgen(js_name = readDictionary, unchecked_return_type = "Promise<string[]>")]
    pub fn read_dictionary(&self) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let words = vault.read_dictionary().await.map_err(to_js)?;
            Ok(serde_wasm_bindgen::to_value(&words)?)
        })
    }

    /// Adds `word` to them.
    #[wasm_bindgen(js_name = addWord, unchecked_return_type = "Promise<void>")]
    pub fn add_word(&self, word: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.add_word(&word).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Takes `word` out of them.
    #[wasm_bindgen(js_name = removeWord, unchecked_return_type = "Promise<void>")]
    pub fn remove_word(&self, word: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.remove_word(&word).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// The notes that link to the note at `path`, sorted by path (issue
    /// #65): every note whose links resolve to it, however the
    /// target is written. Empty when none do, or when the target is not a
    /// note.
    #[wasm_bindgen(js_name = backlinks, unchecked_return_type = "Promise<string[]>")]
    pub fn backlinks(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            serde_wasm_bindgen::to_value(&vault.backlinks(&path).await.map_err(to_js)?)
                .map_err(JsValue::from)
        })
    }

    /// The cells of spreadsheets that link to the note or file at `path`.
    #[wasm_bindgen(js_name = sheetBacklinks, unchecked_return_type = "SheetBacklink[]")]
    pub fn sheet_backlinks(&self, path: String) -> Result<JsValue, JsValue> {
        let path = VaultPath::new(&path).map_err(to_js)?;
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        vault
            .sheet_backlinks(&path)
            .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
            .map_err(JsValue::from)
    }

    /// The spreadsheets and notes whose links could not be read, and why.
    #[wasm_bindgen(js_name = unreadLinks, unchecked_return_type = "UnreadLinks[]")]
    pub fn unread_links(&self) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.unread_links()).map_err(JsValue::from)
    }

    /// The folders and files that could not be read, and why.
    #[wasm_bindgen(unchecked_return_type = "Unreadable[]")]
    pub fn unreadable(&self) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.unreadable()).map_err(JsValue::from)
    }

    /// The notes that import, include or embed `path` directly (ADR-0024,
    /// issue #68), sorted by path. Empty when none do, and for anything
    /// that is not in the index.
    #[wasm_bindgen(js_name = usedBy, unchecked_return_type = "string[]")]
    pub fn used_by(&self, path: String) -> Result<JsValue, JsValue> {
        let path = VaultPath::new(&path).map_err(to_js)?;
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.used_by(&path)).map_err(JsValue::from)
    }

    /// Every note that depends on `path` directly or transitively (issue
    /// #68, for re-rendering after an edit): with A importing B importing
    /// C, editing C invalidates both B and A. Sorted, without duplicates,
    /// never `path` itself, and safe on import cycles.
    #[wasm_bindgen(js_name = dependents, unchecked_return_type = "string[]")]
    pub fn dependents(&self, path: String) -> Result<JsValue, JsValue> {
        let path = VaultPath::new(&path).map_err(to_js)?;
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.dependents(&path)).map_err(JsValue::from)
    }

    /// The bytes of the file at `path` (issue #68): any indexed note or
    /// file, as a `Uint8Array`, or `undefined` when `path` is not in the
    /// index or storage no longer holds it. `.rocky/` and ignored files
    /// are never read.
    #[wasm_bindgen(
        js_name = readFile,
        unchecked_return_type = "Promise<Uint8Array | undefined>"
    )]
    pub fn read_file(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            match vault.read_file(&path).await.map_err(to_js)? {
                Some(bytes) => {
                    let array = js_sys::Uint8Array::new_with_length(bytes.len() as u32);
                    array.copy_from(&bytes);
                    Ok(array.into())
                }
                None => Ok(JsValue::UNDEFINED),
            }
        })
    }

    /// The link rewrites renaming the note at `path` to `name` would make
    /// (issue #67): planned, not applied — see `applyLinkRewrites`. Empty
    /// when the rename changes nothing or breaks no link.
    #[wasm_bindgen(js_name = renameRewrites, unchecked_return_type = "Promise<LinkRewrite[]>")]
    pub fn rename_rewrites(&self, path: String, name: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let rewrites = vault.rename_rewrites(&path, &name).await.map_err(to_js)?;
            serde_wasm_bindgen::to_value(
                &rewrites
                    .iter()
                    .map(LinkRewriteDto::out)
                    .collect::<Vec<LinkRewriteDto>>(),
            )
            .map_err(JsValue::from)
        })
    }

    /// The link rewrites moving the note, file or folder at `path` into
    /// `folder` would make (issue #67): planned, not applied — see
    /// `applyLinkRewrites`. Empty when the move changes nothing or breaks no
    /// link.
    #[wasm_bindgen(js_name = moveRewrites, unchecked_return_type = "Promise<LinkRewrite[]>")]
    pub fn move_rewrites(&self, path: String, folder: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            let rewrites = vault.move_rewrites(&path, &folder).await.map_err(to_js)?;
            serde_wasm_bindgen::to_value(
                &rewrites
                    .iter()
                    .map(LinkRewriteDto::out)
                    .collect::<Vec<LinkRewriteDto>>(),
            )
            .map_err(JsValue::from)
        })
    }

    /// Applies `rewrites` (from `renameRewrites` or `moveRewrites`, issue
    /// #67): each note's links are rewritten in place. Fails with
    /// `LinksNotUpdated`, once all the others are updated, when some links
    /// still have their old target.
    #[wasm_bindgen(
        js_name = applyLinkRewrites,
        unchecked_return_type = "Promise<void>"
    )]
    pub fn apply_link_rewrites(
        &self,
        #[wasm_bindgen(unchecked_param_type = "LinkRewrite[]")] rewrites: JsValue,
    ) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let dtos: Vec<LinkRewriteDto> =
                serde_wasm_bindgen::from_value(rewrites).map_err(|error| {
                    named_error("InvalidPath", &format!("invalid rewrites: {error}"))
                })?;
            let rewrites = dtos
                .into_iter()
                .map(LinkRewriteDto::into_core)
                .collect::<Result<Vec<rocky_core::LinkRewrite>, JsValue>>()?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.apply_link_rewrites(&rewrites).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }
}

fn to_js(error: rocky_core::Error) -> JsValue {
    let name = match &error {
        rocky_core::Error::InvalidPath(_) => "InvalidPath",
        rocky_core::Error::NotFound(_) => "NotFound",
        rocky_core::Error::NotANote(_) => "NotANote",
        rocky_core::Error::InvalidWord(_) => "InvalidWord",
        rocky_core::Error::InvalidProperties(_) => "InvalidProperties",
        rocky_core::Error::Storage(_) => "Storage",
        rocky_core::Error::InvalidName { .. } => "InvalidName",
        rocky_core::Error::AlreadyExists(_) => "AlreadyExists",
        rocky_core::Error::DuplicateName { .. } => "DuplicateName",
        rocky_core::Error::UnknownNoteType(_) => "UnknownNoteType",
        rocky_core::Error::InvalidTemplate { .. } => "InvalidTemplate",
        rocky_core::Error::LinksNotUpdated { .. } => "LinksNotUpdated",
    };
    named_error(name, &error.to_string())
}

fn busy() -> JsValue {
    named_error("Busy", "another call to this vault is still running")
}

fn named_error(name: &str, message: &str) -> JsValue {
    let error = js_sys::Error::new(message);
    error.set_name(name);
    error.into()
}
