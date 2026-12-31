//! Rocky's vault core (ADR-0016): one crate that runs natively (Tauri, the
//! self-hosted server) and as WASM in a Web Worker on the web.
//!
//! - [`Vault`] is the vault: open it on a [`Storage`] backend, then read its
//!   tree and read and write notes. Everything the UI asks of a vault goes
//!   through it. [`Vault::rescan`] reconciles the index with storage after
//!   changes made outside Rocky and reports what changed as an [`IndexDelta`].
//! - [`Storage`] is the storage backend seam (ADR-0019). This crate ships
//!   [`MemoryStorage`] and, natively, [`FolderStorage`] (a folder on the
//!   device); `rocky-wasm` adds a JS-backed one (OPFS and the File System
//!   Access API).
//! - [`VaultPath`] names a file or folder inside a vault.
//! - [`DocumentTypes`] decides which paths are notes and which extension new
//!   notes use; the default lookup contains Typst only (ADR-0027).
//! - [`TrashEntry`] is a file in the vault's fallback trash (ADR-0019),
//!   listed and restored through [`Vault`].
//! - [`NoteHeader`] and [`Properties`] read and write a note's properties
//!   (ADR-0020).
//! - [`extract_links`] reads a note's scheme-less links, and
//!   [`Vault::resolve_link`] resolves a link target (ADR-0021, ADR-0030),
//!   including its `#heading` fragment (issue #63).
//! - [`extract_headings`] reads a note's headings, and [`match_heading`]
//!   finds the heading a `#fragment` points at: label first, then text.
//! - [`Vault::create_from_template`] makes a file from another whose
//!   `{{ name }}` marks [`TemplateValues`] fill in, and
//!   [`Vault::insert_template`] puts one in a note that is being edited.
//! - [`Settings`] are the workspace settings, in `.rocky/settings.json`.
//! - [`FolderSettings`] are what the user chose for a folder, in its
//!   `.rocky.json` (ADR-0043).
//! - [`Turn`] tells which calls a vault that is only listed can answer.
//! - The window layout is kept as text in `.rocky/layout.json`
//!   ([`Vault::read_layout`], [`Vault::write_layout`]).

mod contain;
mod dependencies;
mod document;
mod drawing;
mod error;
#[cfg(not(target_arch = "wasm32"))]
mod folder;
mod folder_items;
mod folder_settings;
mod headings;
mod ignore;
mod index;
mod json_edit;
mod layout;
mod links;
mod look_ahead;
mod markdown;
mod markdown_blocks;
mod memory;
mod name;
mod path;
mod plugins;
mod properties;
mod property_links;
mod property_type;
mod search;
mod search_text;
mod settings;
mod snippets;
mod source;
mod spreadsheet;
mod storage;
mod template;
mod text;
mod trash;
mod tree;
mod turn;
mod vault;
mod yaml_edit;

pub use dependencies::{extract_dependencies, resolve_dependency};
pub use document::{DocumentType, DocumentTypes};
pub use error::{Error, Result};
#[cfg(not(target_arch = "wasm32"))]
pub use folder::FolderStorage;
pub use folder_items::{FolderItem, ItemsChange, TreeExtra};
pub use folder_settings::{FolderChanges, FolderSettings, FolderTemplate};
pub use headings::{Heading, extract_headings, match_heading};
pub use links::{Link, LinkSyntax, Resolution, ResolvedLink, extract_links};
pub use markdown::{extract_markdown_headings, extract_markdown_links, match_markdown_heading};
pub use memory::MemoryStorage;
pub use name::NameProblem;
pub use path::VaultPath;
pub use plugins::PluginFolder;
pub use properties::{
    HeaderFormat, NoteHeader, Properties, PropertiesError, RESERVED_PROPERTIES, Value, is_reserved,
};
pub use property_links::YamlQuote;
pub use property_type::{PropertyHiding, PropertyType};
pub use search::{SearchMatch, SearchResult};
pub use settings::{LinkTargetStyle, MarkdownLinks, NameCollisions, Settings};
pub use snippets::Snippet;
pub use storage::{Changed, Changes, DirEntry, EntryKind, FileVersion, Stat, Storage};
pub use template::{NoteInEditor, TemplateInsertion, TemplateValues, TextChange};
pub use trash::TrashEntry;
pub use tree::{NodeKind, TreeChanges, TreeNode};
pub use turn::Turn;
pub use vault::{
    ChildNote, DrawingConversion, FolderDetails, IndexDelta, InheritedTemplate, LinkRewrite,
    MadeFile, NoteSummary, PartLink, PropertyTypes, PropertyUse, ScriptNote, SheetBacklink,
    SweepStep, UnreadLinks, Unreadable, ValueUse, Vault, sweep_pause,
};
