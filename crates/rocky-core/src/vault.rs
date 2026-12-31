use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use futures_util::future::join_all;

use crate::dependencies::{module_name_to_keep, path_like, resolve_dependency};
use crate::drawing::{Drawing, escape};
use crate::folder_settings::{FOLDER_FILE, FolderSettings};
use crate::headings::{Heading, match_heading};
use crate::ignore::IgnoreRules;
use crate::index::{Content, DrawingKind, Index, NoteIndex};
use crate::links::{
    Link, LinkSyntax, ParentResolution, Resolution, ResolvedLink, Target, extract_links,
    has_url_scheme, join_relative, relative_target,
};
use crate::markdown::{address, extract_markdown_links, match_markdown_heading, percent_encode};
use crate::search::{SearchResult, search_note, search_pages};
use crate::search_text::{SearchText, hash_key};
use crate::settings::{LinkTargetStyle, MarkdownLinks, settings_path};
use crate::spreadsheet::{self, LARGEST_FILE, SheetLinks, is_spreadsheet};
use crate::text::{bytes_of, is_marked, text_of};
use crate::trash::{self, TrashEntry};
use crate::tree::{self, NodeKind, TreeNode, name_key, note_name_key};
use crate::{
    DirEntry, DocumentType, DocumentTypes, EntryKind, Error, FileVersion, HeaderFormat,
    NameCollisions, NameProblem, NoteHeader, Properties, Result, Settings, Storage, TemplateValues,
    Value, VaultPath,
};

mod convert;
mod folders;
mod moves;
mod property_types;
mod property_uses;
mod resolve;
mod search_index;
mod sheets;
mod sweep;
mod templates;
mod tree_changes;

use convert::converted_path;
pub use convert::{DrawingConversion, PartLink};
pub use folders::{FolderDetails, InheritedTemplate};
use moves::{Importers, map_through_moves};
pub use property_types::PropertyTypes;
pub use property_uses::{PropertyUse, ValueUse};
use resolve::ends_with;
pub use sheets::{SheetBacklink, UnreadLinks};
pub(crate) use sweep::spread;
use sweep::{Due, FOLDERS, Sweep, indexable};
pub(crate) use sweep::{LISTS, READS};
pub use sweep::{SweepStep, sweep_pause};
use tree_changes::Told;

/// A note created under a parent by [`Vault::create_child_note`].
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ChildNote {
    /// The new note.
    pub path: VaultPath,
    /// Where the parent is now: it moves to `X/X.typ` when it was a plain
    /// note `X.typ`.
    pub parent: VaultPath,
    /// The links its parent's move breaks: planned, not applied, as those of
    /// [`Vault::move_rewrites`]. Empty when the parent stays.
    pub rewrites: Vec<LinkRewrite>,
}

/// A folder or file of the vault that Rocky may not or cannot read
/// ([`Vault::unreadable`]).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Unreadable {
    pub path: VaultPath,
    /// The storage's own words, `Permission denied (os error 13)`, or what is
    /// wrong with a note: `is too large`.
    pub reason: String,
}

/// A link rewrite a rename or move would make (issue #67): the link in the
/// note at `note` — at its path AFTER the operation — whose target text at
/// `range` changes from `old_target` to `new_target`. The link may also be in a
/// spreadsheet, which is no note and has no text: its `range` is then its place
/// among the links there. An entry of the note's
/// `parents` (ADR-0025) counts as one, and so does a path in a Typst note's
/// `#import`, `image("…")` or the like (ADR-0024).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct LinkRewrite {
    /// The note holding the link, at its path after the operation.
    pub note: VaultPath,
    /// The byte range of the target inside the note's text, as
    /// `extract_links` reports it: the whole string literal inside the
    /// quotes.
    pub range: Range<usize>,
    /// The link's target as written now, unescaped.
    pub old_target: String,
    /// The target that still points at the same note after the operation,
    /// in the workspace's link-target style, carrying the original
    /// `#heading` fragment when the target had one. A path in a Typst note
    /// stays relative or from the vault root, as it was.
    pub new_target: String,
}

/// A note's text with its `parents` updated, and the range of each of its
/// links before and in it.
type Rehomed = (String, Vec<(Range<usize>, Range<usize>)>);

/// An open vault: its storage backend plus the vault index built from it.
///
/// The index lives in memory and is rebuilt on [`Vault::open`] and by
/// [`Vault::rescan`]; the files in storage stay the source of truth.
pub struct Vault<S> {
    storage: S,
    settings: Settings,
    /// Whether `.rocky/settings.json` exists: false until a vault's settings
    /// are first written (a profile is offered then, issue #106).
    has_settings: bool,
    ignore: IgnoreRules,
    /// How paths map to document types and new notes get their extension.
    types: DocumentTypes,
    index: Index,
    /// The text plugins extracted from their files for search, by content
    /// (issue #94). Kept in `.rocky/search-text.json`; empty unless a plugin
    /// opted in.
    search_text: SearchText,
    /// The size of the text as last saved, and of what came in since.
    saved_text: usize,
    unsaved_text: usize,
    /// The sweep under way, between two of its steps.
    sweep: Option<Sweep>,
    /// Where the next sweep has to look, whatever storage says.
    due: Due,
    /// Whether storage tells what other programs change.
    watched: bool,
    /// Whether the notes were read since the vault was listed.
    indexed: bool,
    /// The hashes of what was read of files before then, to notice when the
    /// index then finds something else in them.
    read_early: Mutex<HashMap<VaultPath, u64>>,
    /// What the last sweep could not read, and why.
    unreadable: BTreeMap<VaultPath, String>,
    /// What those who show the tree were told of it.
    told: Told,
}

impl<S: Storage> Vault<S> {
    /// Opens the vault kept in `storage` and builds its index. `.rocky/` and
    /// `.git/` are never indexed, nor is anything matching an ignore pattern
    /// from the workspace settings (`.rocky/settings.json`).
    pub async fn open(storage: S) -> Result<Self> {
        Self::open_with_document_types(storage, DocumentTypes::default()).await
    }

    /// Opens a vault with a custom document-type lookup. Production uses
    /// [`Vault::open`], whose lookup contains Typst only; custom lookups let
    /// tests and future document types exercise the same vault rules.
    pub async fn open_with_document_types(storage: S, types: DocumentTypes) -> Result<Self> {
        let mut vault = Self::unlisted(storage, types).await?;
        vault.rescan().await?;
        vault.index.forget_placed();
        Ok(vault)
    }

    /// Opens the vault kept in `storage` without reading its notes yet, which
    /// is most of the work where storage is slow, as in a browser. The first
    /// sweep reads them: call [`Vault::sweep_step`] until it is done. [`Turn`]
    /// tells which calls can be answered before that.
    ///
    /// [`Turn`]: crate::Turn
    ///
    /// Until then the tree has every folder and file but no clones or icons, files can
    /// be read, written and created, and the vault does not know yet what the
    /// notes say: their titles, aliases, headings and links. The first sweep
    /// reports, besides what changed since the files were listed or read, a
    /// delta without any paths when the tree got clones or icons.
    pub async fn open_listed(storage: S) -> Result<Self> {
        let mut vault = Self::unlisted(storage, DocumentTypes::default()).await?;
        let mut folders = vec![VaultPath::ROOT];
        let (mut listed, mut gone) = (Vec::new(), Vec::new());
        while !folders.is_empty() {
            let now = folders.split_off(folders.len().saturating_sub(FOLDERS));
            let listings = vault.storage.list_all_names(&now).await;
            let listings: Vec<_> = now.into_iter().zip(listings).collect();
            let (ignore, types) = (&vault.ignore, &vault.types);
            let inside = spread(&listings, |(folder, listing)| {
                let entries = listing.as_ref().ok()?;
                Some(indexable(ignore, types, folder, entries))
            });
            for ((folder, listing), inside) in listings.into_iter().zip(inside) {
                match listing {
                    // Deleted since its parent was listed.
                    Err(Error::NotFound(_)) if !folder.is_root() => {
                        gone.push(folder);
                    }
                    Err(error) if !folder.is_root() => {
                        let reason = sweep::reason(&folder, error);
                        vault.unreadable.insert(folder, reason);
                    }
                    listing => drop(listing?),
                }
                for found in inside.into_iter().flatten() {
                    if found.kind == NodeKind::Folder {
                        folders.push(found.path.clone());
                    }
                    listed.push((found.path, found.kind, found.document_type));
                }
            }
        }
        vault.index = Index::listed(listed);
        for folder in gone {
            vault.index.remove(&folder);
        }
        vault.index.forget_placed();
        Ok(vault)
    }

    /// The vault kept in `storage`, with nothing in its index yet.
    async fn unlisted(storage: S, mut types: DocumentTypes) -> Result<Self> {
        let (settings, has_settings) = match storage.read(&settings_path()?).await? {
            Some(bytes) => (Settings::from_json(&bytes), true),
            None => (Settings::default(), false),
        };
        apply_plugin_types(&mut types, &settings);
        let search_text = SearchText::load(&storage).await?;
        Ok(Self {
            storage,
            ignore: IgnoreRules::new(&settings.ignore),
            settings,
            has_settings,
            types,
            index: Index::default(),
            search_text,
            saved_text: 0,
            unsaved_text: 0,
            sweep: None,
            due: Due::Anywhere,
            watched: false,
            indexed: false,
            read_early: Mutex::default(),
            unreadable: BTreeMap::new(),
            told: Told::new(),
        })
    }

    /// Whether the vault knows what its notes say: false from
    /// [`Vault::open_listed`] until the first sweep is done.
    pub fn is_indexed(&self) -> bool {
        self.indexed
    }

    /// The folders and files that could not be read when they were last looked
    /// at, sorted by path. They are in the tree, but what is in them is not
    /// known. A vault of projects may have some that belong to another user,
    /// such as what a container made.
    pub fn unreadable(&self) -> Vec<Unreadable> {
        let mut unreadable = self.unreadable.clone();
        for (path, reason) in self.unread_notes() {
            unreadable
                .entry(path.clone())
                .or_insert_with(|| reason.to_owned());
        }
        unreadable
            .into_iter()
            .map(|(path, reason)| Unreadable { path, reason })
            .collect()
    }

    /// The notes that only their name, and mostly their text, is known of, and
    /// why.
    fn unread_notes(&self) -> impl Iterator<Item = (&VaultPath, &'static str)> {
        let notes = self.index.notes().iter();
        notes.filter_map(|(path, note)| Some((path, note.unread?)))
    }

    /// The storage behind the open vault.
    pub fn storage(&self) -> &S {
        &self.storage
    }

    /// The workspace settings, as read from `.rocky/settings.json`.
    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Whether the vault has saved settings (`.rocky/settings.json`). A vault
    /// without them is being opened for the first time, so the app offers a
    /// profile (issue #106); the defaults apply meanwhile.
    pub fn has_settings(&self) -> bool {
        self.has_settings
    }

    /// The window layout saved in `.rocky/layout.json` (issue #87), as the
    /// text it was written with; `None` for a vault that has none yet. The
    /// core never reads it: the app owns its shape.
    pub async fn read_layout(&self) -> Result<Option<String>> {
        crate::layout::read(&self.storage).await
    }

    /// Saves `text` as the window layout in `.rocky/layout.json`, leaving
    /// the workspace settings alone.
    pub async fn write_layout(&self, text: &str) -> Result<()> {
        crate::layout::write(&self.storage, text).await
    }

    /// The CSS files in `.rocky/snippets/`, sorted by name (issue #72).
    pub async fn list_snippets(&self) -> Result<Vec<crate::Snippet>> {
        crate::snippets::list(&self.storage).await
    }

    /// The folders in `.rocky/plugins/`, sorted by name (issue #91): empty
    /// until the vault allows third-party plugins.
    pub async fn list_plugins(&self) -> Result<Vec<crate::PluginFolder>> {
        if !self.settings.allow_third_party_plugins {
            return Ok(Vec::new());
        }
        crate::plugins::list(&self.storage).await
    }

    /// The text of the file at `path` inside the folder of third-party plugin
    /// `id` (issue #91); `None` when there is none, and always `None` until the
    /// vault allows third-party plugins. Fails with `InvalidPath` when `id` or
    /// `path` would leave the plugin's folder.
    pub async fn read_plugin_file(&self, id: &str, path: &str) -> Result<Option<String>> {
        if !self.settings.allow_third_party_plugins {
            return Ok(None);
        }
        crate::plugins::read_file(&self.storage, id, path).await
    }

    /// Saves `settings` as the workspace settings in `.rocky/settings.json`
    /// and applies them: changed ignore patterns rebuild the index.
    pub async fn write_settings(&mut self, settings: Settings) -> Result<()> {
        self.storage
            .write(&settings_path()?, &settings.to_json())
            .await?;
        let rescan = settings.ignore != self.settings.ignore
            || note_plugins(&settings) != note_plugins(&self.settings);
        self.settings = settings;
        self.has_settings = true;
        apply_plugin_types(&mut self.types, &self.settings);
        if rescan {
            self.ignore = IgnoreRules::new(&self.settings.ignore);
            self.index = self.index.emptied();
            self.told = Told::new();
            self.rescan().await?;
        }
        Ok(())
    }

    /// Records the folders `path` is in.
    fn index_folders_of(&mut self, path: &VaultPath) {
        let mut parent = path.parent();
        while let Some(folder) = parent.filter(|folder| !folder.is_root()) {
            parent = folder.parent();
            self.index.insert_folder(folder);
        }
    }

    /// The vault's tree overlay, rooted at the vault root: the physical
    /// folder tree plus the extra positions of files and folders that the
    /// settings of folders name, and those of notes declared by `parents`.
    pub fn tree(&self) -> TreeNode {
        tree::build(
            self.index.entries(),
            self.index.notes(),
            self.index.folders(),
            &self.clone_edges(),
            &self.types,
        )
    }

    /// What is at `path` in the index; `None` when nothing is.
    pub fn kind(&self, path: &VaultPath) -> Option<NodeKind> {
        self.index.kind(path)
    }

    /// The indexed file's document type: Typst for a Typst note, another
    /// registered note type for a custom lookup, or `None` for a non-note
    /// file, folder or path outside the index (ADR-0027).
    pub fn document_type(&self, path: &VaultPath) -> Option<&DocumentType> {
        self.index.file_types().get(path)?.as_ref()
    }

    /// The text of the note at `path`, without a byte order mark.
    pub async fn read_note(&self, path: &VaultPath) -> Result<String> {
        Ok(self.read_stored(path).await?.text)
    }

    /// The note at `path` as it is in storage now.
    async fn read_stored(&self, path: &VaultPath) -> Result<StoredNote> {
        match self.index.kind(path) {
            Some(NodeKind::Note) => {}
            Some(_) => return Err(Error::NotANote(path.clone())),
            None => return Err(Error::NotFound(path.clone())),
        }
        let bytes = self
            .storage
            .read(path)
            .await?
            .ok_or_else(|| Error::NotFound(path.clone()))?;
        self.note_read(path, &bytes);
        match std::str::from_utf8(&bytes) {
            Ok(_) => Ok(StoredNote {
                text: text_of(&bytes).into_owned(),
                marked: is_marked(&bytes),
                hash: content_hash(&bytes),
            }),
            Err(_) => Err(Error::Storage(format!("\"{path}\" is not UTF-8 text"))),
        }
    }

    /// The bytes of the file at `path` (issue #68): any indexed note or
    /// file, as storage holds it. `None` when `path` is not in the index —
    /// a folder, a path the vault ignores, or one storage no longer holds —
    /// so `.rocky/` and ignored files are never read.
    pub async fn read_file(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        match self.index.kind(path) {
            Some(NodeKind::Note) | Some(NodeKind::File) => {}
            _ => return Ok(None),
        }
        let bytes = self.storage.read(path).await?;
        if let Some(bytes) = &bytes {
            self.note_read(path, bytes);
        }
        Ok(bytes)
    }

    /// Saves `text` as the file at `path` (issue #92): any indexed file, such
    /// as the code and text files the Code plugin edits. A byte order mark the
    /// file has stays, though `text` has none. Otherwise as
    /// [`Vault::write_file`].
    pub async fn write_text(&mut self, path: &VaultPath, text: &str) -> Result<()> {
        match self.index.kind(path) {
            Some(NodeKind::Note | NodeKind::File) => {
                let bytes = self.marked_as_before(path, text).await?;
                self.write_file(path, &bytes).await
            }
            _ => Err(Error::NotFound(path.clone())),
        }
    }

    /// The bytes that save `text` at `path`: with a byte order mark when the
    /// file there now has one.
    async fn marked_as_before<'a>(&self, path: &VaultPath, text: &'a str) -> Result<Cow<'a, [u8]>> {
        let before = self.storage.read(path).await?;
        Ok(bytes_of(
            text,
            before.is_some_and(|before| is_marked(&before)),
        ))
    }

    /// Saves `bytes`, all there is, as the file at `path`: any indexed file.
    /// The index follows a note's text, which must be UTF-8. `NotFound` for a
    /// path that is not an indexed file: a folder, a missing path, or one the
    /// vault ignores (`.rocky/` included). It never creates files.
    pub async fn write_file(&mut self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        match self.index.kind(path) {
            Some(NodeKind::Note) if std::str::from_utf8(bytes).is_err() => {
                Err(Error::Storage(format!("\"{path}\" is not UTF-8 text")))
            }
            Some(NodeKind::Note | NodeKind::File) => {
                self.storage.write(path, bytes).await?;
                self.index_folders_of(path);
                self.index_file(path, bytes);
                Ok(())
            }
            _ => Err(Error::NotFound(path.clone())),
        }
    }

    /// Creates the file `name` (with its extension) in `folder`, holding
    /// `bytes`, and returns its path: how a plugin makes a file of its own
    /// kind, such as a drawing. Checks like [`Vault::create_note`] (`NotFound`
    /// for a folder the tree lacks, `InvalidName`, `AlreadyExists`), but a name
    /// whose document type is a note type is refused: notes go through
    /// [`Vault::create_note`], which keeps the note index.
    pub async fn create_file(
        &mut self,
        folder: &VaultPath,
        name: &str,
        bytes: &[u8],
    ) -> Result<VaultPath> {
        let path = self.new_child(folder, name, "").await?;
        if self.types.is_note(&path) {
            return Err(Error::Storage(format!(
                "\"{path}\" is a note: create it with create_note"
            )));
        }
        self.storage.write(&path, bytes).await?;
        self.index_file(&path, bytes);
        Ok(path)
    }

    /// Copies the note or file at `path`, byte for byte, in the same folder, and
    /// returns the copy's path. Its name is the original's with the first number
    /// that is free, from 1, in place of the one it may end in: `Ideas 2.typ` for
    /// `Ideas 1.typ`. For a note, whose name is its identity, that is one no note
    /// in the vault has, nor its folder, whose note it would become. Nothing is
    /// ever written over.
    pub async fn copy_file(&mut self, path: &VaultPath) -> Result<VaultPath> {
        let is_note = match self.index.kind(path) {
            Some(NodeKind::Note) => true,
            Some(NodeKind::File) => false,
            Some(NodeKind::Folder) => {
                return Err(Error::Storage(format!("\"{path}\" is a folder")));
            }
            None => return Err(Error::NotFound(path.clone())),
        };
        let folder = path.parent().unwrap_or(VaultPath::ROOT);
        let (name, extension) = match self.types.note_name(path) {
            Some(name) => (name, self.types.extension(path).unwrap_or_default()),
            None => split_extension(path.name()),
        };
        if is_note {
            check_name(name)?;
        }
        let mut taken: BTreeSet<String> = BTreeSet::new();
        if is_note {
            let notes = self.index.entries().iter();
            let notes = notes.filter(|(_, kind)| **kind == NodeKind::Note);
            taken.extend(notes.map(|(note, _)| name_key(note, &self.types)));
            taken.insert(note_name_key(folder.name()));
        }
        let base = without_number(name);
        let mut number = 1_u64;
        let copy = loop {
            let name = format!("{base} {number}");
            let copy = folder.join(&format!("{name}{extension}"))?;
            number += 1;
            if taken.contains(&note_name_key(&name)) || self.index.kind(&copy).is_some() {
                continue;
            }
            match self.storage.copy(path, &copy).await {
                // Something the vault does not show.
                Err(Error::AlreadyExists(at)) if at == copy => {}
                Err(error) => return Err(error),
                Ok(()) => break copy,
            }
        };
        self.index_unread(&copy).await;
        Ok(copy)
    }

    /// Indexes the file at `path`, of which nothing is known. One too large to be
    /// read is there without its content.
    async fn index_unread(&mut self, path: &VaultPath) {
        let size = self.storage.stat(path).await.ok().flatten();
        if size.is_some_and(|stat| stat.size <= LARGEST_FILE) {
            return self.index_put(path).await;
        }
        self.index_file(path, &[]);
        if is_spreadsheet(path) {
            self.index.set_sheet(path.clone(), SheetLinks::too_large());
        }
        self.index.set_content(path.clone(), Content::default());
    }

    /// Creates an empty note named `name` (a note name, without its document
    /// type's extension) in `folder`, of the vault's default note type
    /// (`defaultNoteType`, Typst while that type's plugin is off), and
    /// returns its path.
    pub async fn create_note(&mut self, folder: &VaultPath, name: &str) -> Result<VaultPath> {
        let document_type = self.types.default_note_type().clone();
        self.create_note_of(folder, name, &document_type).await
    }

    /// Like [`Vault::create_note`], but of `document_type`, whatever the
    /// default is. `UnknownNoteType` when the vault has no such note type on.
    pub async fn create_note_of(
        &mut self,
        folder: &VaultPath,
        name: &str,
        document_type: &DocumentType,
    ) -> Result<VaultPath> {
        let extension = self
            .types
            .extension_of(document_type)
            .ok_or_else(|| Error::UnknownNoteType(document_type.to_string()))?
            .to_owned();
        let path = self.new_child(folder, name, &extension).await?;
        self.check_unique(name, None)?;
        let bytes = document_type.new_note().as_bytes();
        self.storage.write(&path, bytes).await?;
        self.index_file(&path, bytes);
        Ok(path)
    }

    /// Creates an empty note named `name` as a child of `parent`, which may
    /// be a folder or any note (ADR-0025). A plain note `X.typ` is turned
    /// into the folder note `X/X.typ` first, so the child is created in
    /// `X/`; a folder note's children go in its folder. Nothing moves when
    /// the child can't be created. The parent's own `parents` follow its move;
    /// the links to it and in it are for [`Vault::apply_link_rewrites`].
    pub async fn create_child_note(&mut self, parent: &VaultPath, name: &str) -> Result<ChildNote> {
        self.create_child_note_from(parent, name, None).await
    }

    /// [`Vault::create_child_note`], made from a template with its values as
    /// [`Vault::create_from_template`] does, when one is given.
    pub async fn create_child_note_from(
        &mut self,
        parent: &VaultPath,
        name: &str,
        template: Option<(&VaultPath, &TemplateValues)>,
    ) -> Result<ChildNote> {
        let folder = match self.folder_inside(parent)? {
            FolderInside::There(folder) => folder,
            FolderInside::New(folder) => {
                let child = NewChild::Note { name, template };
                return self.fill_plain_note(parent, folder, child).await;
            }
        };
        let path = self.create_child(&folder, name, template).await?;
        Ok(ChildNote {
            path,
            parent: parent.clone(),
            rewrites: Vec::new(),
        })
    }

    /// The folder that has what is put inside `parent`, a folder or a note.
    fn folder_inside(&self, parent: &VaultPath) -> Result<FolderInside> {
        Ok(match self.index.kind(parent) {
            Some(NodeKind::Folder) => FolderInside::There(parent.clone()),
            Some(NodeKind::Note) if self.is_folder_note(parent) => {
                FolderInside::There(parent.parent().unwrap_or(VaultPath::ROOT))
            }
            Some(NodeKind::Note) => {
                let stem = self.types.note_name(parent).unwrap_or(parent.name());
                let around = parent.parent().unwrap_or(VaultPath::ROOT);
                FolderInside::New(around.join(stem)?)
            }
            Some(NodeKind::File) => return Err(Error::NotANote(parent.clone())),
            None if parent.is_root() => FolderInside::There(VaultPath::ROOT),
            None => return Err(Error::NotFound(parent.clone())),
        })
    }

    async fn create_child(
        &mut self,
        folder: &VaultPath,
        name: &str,
        template: Option<(&VaultPath, &TemplateValues)>,
    ) -> Result<VaultPath> {
        match template {
            Some((template, values)) => {
                self.create_from_template(template, folder, name, values)
                    .await
            }
            None => self.create_note(folder, name).await,
        }
    }

    /// Has the plain note at `parent` be the folder note of `folder`, with
    /// `child` in that.
    async fn fill_plain_note(
        &mut self,
        parent: &VaultPath,
        folder: VaultPath,
        child: NewChild<'_>,
    ) -> Result<ChildNote> {
        let moved = folder.join(parent.name())?;
        if self.storage.stat(&moved).await?.is_some() {
            return Err(Error::AlreadyExists(moved));
        }
        let moves = [(parent.clone(), moved.clone())];
        let mut after = self.planned_index(&moves);
        if let NewChild::Note { name, template } = child {
            check_name(name)?;
            let extension = template.and_then(|(template, _)| self.types.extension(template));
            let extension = extension.unwrap_or(self.types.default_extension());
            let path = folder.join(&format!("{name}{extension}"))?;
            if path == moved || self.storage.stat(&path).await?.is_some() {
                return Err(Error::AlreadyExists(path));
            }
            self.check_unique(name, None)?;
            // The child can have the name of a note that the parent links to.
            after.index_file(&path, b"");
        }
        let rehomed = self.rehomed(parent, &moves, &after).await?;
        // The `parents` of other notes go on naming the parent by its old path.
        let mut rewrites = self
            .rewrites_for(&moves, &after, |source, link, old| {
                !matches!(link.syntax, LinkSyntax::Parent(_)) && (source == parent || old == parent)
            })
            .await?;
        let there = self.storage.stat(&folder).await?;
        let is_new = there.is_none();
        match there {
            None => {
                self.storage.create_folder(&folder).await?;
                self.index.make_folder(folder.clone());
            }
            Some(stat) if stat.kind == EntryKind::Folder && self.is_folder(&folder) => {}
            Some(_) => return Err(Error::AlreadyExists(folder)),
        }
        // First, so that nothing has moved when there is no room for it.
        let made = match child {
            NewChild::Note { name, template } => self.create_child(&folder, name, template).await,
            NewChild::Clone(path) => self.show_in(path, &folder).await.map(|()| path.clone()),
        };
        let path = match made {
            Ok(path) => path,
            Err(error) => {
                if is_new {
                    self.drop_empty(&folder).await?;
                }
                return Err(error);
            }
        };
        if let Err(error) = self.move_entry(parent, &moved).await {
            self.take_back(child, &folder, is_new).await?;
            return Err(error);
        }
        if let Some((text, ranges)) = rehomed {
            if let Err(error) = self.write_note(&moved, &text).await {
                self.move_entry(&moved, parent).await?;
                self.take_back(child, &folder, is_new).await?;
                return Err(error);
            }
            for rewrite in rewrites.iter_mut().filter(|rewrite| rewrite.note == moved) {
                if let Some((_, now)) = ranges.iter().find(|(was, _)| *was == rewrite.range) {
                    rewrite.range = now.clone();
                }
            }
        }
        Ok(ChildNote {
            path,
            parent: moved,
            rewrites,
        })
    }

    /// Takes a clone out of `folder` again, whose note could not move there. A
    /// note that was made stays.
    async fn take_back(
        &mut self,
        child: NewChild<'_>,
        folder: &VaultPath,
        is_new: bool,
    ) -> Result<()> {
        if let NewChild::Clone(path) = child {
            self.show_no_more_in(path, folder).await?;
            if is_new {
                self.drop_empty(folder).await?;
            }
        }
        Ok(())
    }

    /// Deletes `folder` if nothing is in it.
    async fn drop_empty(&mut self, folder: &VaultPath) -> Result<()> {
        let listed = self.storage.list(folder).await;
        if listed.is_ok_and(|inside| inside.is_empty()) {
            self.storage.delete(folder).await?;
            self.index.remove(folder);
        }
        Ok(())
    }

    /// The text of the note at `path` after `moves`, when some of its
    /// `parents` have to be written another way to name the same places from
    /// where it is then, and where each of its links was and is in it. Fails
    /// when they cannot be.
    async fn rehomed(
        &self,
        path: &VaultPath,
        moves: &[(VaultPath, VaultPath)],
        after: &Vault<()>,
    ) -> Result<Option<Rehomed>> {
        let known = self.index.notes().get(path);
        if known.is_none_or(|note| note.parents.is_empty()) {
            return Ok(None);
        }
        let stored = self.read_stored(path).await?;
        let note = self.note_index(path, &stored);
        let mut rewrites = self.broken_links(path, &note, moves, after, &|_, link, _| {
            matches!(link.syntax, LinkSyntax::Parent(_))
        });
        if rewrites.is_empty() {
            return Ok(None);
        }
        rewrites.sort_by_key(|rewrite| std::cmp::Reverse(rewrite.range.start));
        let rewrites: Vec<&LinkRewrite> = rewrites.iter().collect();
        let moved = map_through_moves(moves, path);
        match after.rewritten(&moved, &stored.text, &note, &rewrites, &Importers::new()) {
            Some((text, now)) => {
                let ranges = note.targets().zip(now.targets());
                let ranges = ranges.map(|(was, now)| (was.range.clone(), now.range.clone()));
                Ok(Some((text, ranges.collect())))
            }
            None => Err(Error::InvalidProperties(format!(
                "\"{path}\" moves into a folder of its own to have children, and its `parents` cannot be updated for that; write them without `./` and `../` in source view"
            ))),
        }
    }

    /// Creates an empty folder named `name` in `folder`, and returns its
    /// path.
    pub async fn create_folder(&mut self, folder: &VaultPath, name: &str) -> Result<VaultPath> {
        let path = self.new_child(folder, name, "").await?;
        self.storage.create_folder(&path).await?;
        self.index.make_folder(path.clone());
        Ok(path)
    }

    /// Moves the note, file or folder at `path` (with its contents) to the
    /// trash: the operating system's trash where the storage has one
    /// (desktop), else the vault's fallback trash, `.rocky/trash/`. Rocky
    /// never destroys files. It has no place in the order of its folder any more.
    pub async fn trash(&mut self, path: &VaultPath) -> Result<()> {
        if path.is_root() {
            return Err(Error::InvalidPath(path.to_string()));
        }
        if self.index.kind(path).is_none() {
            return Err(Error::NotFound(path.clone()));
        }
        // First: a failure then leaves all as it was.
        let written = self.follow_in_folders(path, None).await?;
        if let Err(error) = self.storage.trash(path).await {
            return Err(self.restored(written, error).await);
        }
        for entry in self.index.inside(path) {
            self.index.remove(&entry);
        }
        Ok(())
    }

    /// Whether [`Vault::trash`] sends files to the operating system's trash
    /// (desktop) rather than the vault's fallback trash.
    pub fn uses_system_trash(&self) -> bool {
        self.storage.has_system_trash()
    }

    /// What is in the vault's fallback trash, by place in the trash. Files
    /// sent to the operating system's trash are restored from there, not
    /// listed here.
    pub async fn trashed(&self) -> Result<Vec<TrashEntry>> {
        trash::list(&self.storage, &self.types).await
    }

    /// Moves the fallback-trash entry at `path` (a [`TrashEntry::path`])
    /// back to where it was deleted from, recreating the folders it was in,
    /// and returns that path. Fails with [`Error::AlreadyExists`], leaving
    /// it in the trash, when something is at that path now.
    pub async fn restore(&mut self, path: &VaultPath) -> Result<VaultPath> {
        let original = trash::restore(&self.storage, path, &self.types).await?;
        if !self.ignore.is_ignored(&original) {
            self.index_folders_of(&original);
            match self.storage.stat(&original).await?.map(|stat| stat.kind) {
                Some(EntryKind::Folder) => {
                    self.index.make_folder(original.clone());
                    let mut folders = vec![original.clone()];
                    while let Some(folder) = folders.pop() {
                        let listing = match self.listing(&folder).await {
                            Ok(listing) => listing,
                            // It is back all the same.
                            Err(error) => {
                                let reason = sweep::reason(&folder, error);
                                self.unreadable.insert(folder, reason);
                                continue;
                            }
                        };
                        for found in listing {
                            if found.kind == NodeKind::Folder {
                                folders.push(found.path.clone());
                                self.index.insert_folder(found.path);
                            } else {
                                self.index_put(&found.path).await;
                            }
                        }
                    }
                }
                Some(EntryKind::File) => self.index_put(&original).await,
                None => {}
            }
        }
        Ok(original)
    }

    /// Indexes the file at `path`, which was put there whole. One that may not be read
    /// is there without its content, for a sweep to try again.
    async fn index_put(&mut self, path: &VaultPath) {
        match self.storage.read(path).await {
            Ok(Some(bytes)) => self.index_file(path, &bytes),
            Ok(None) => {}
            Err(error) => {
                let reason = sweep::reason(path, error);
                self.unreadable.insert(path.clone(), reason);
                self.index_file(path, &[]);
                if is_spreadsheet(path) {
                    self.index.set_sheet(path.clone(), SheetLinks::refused());
                }
                self.index.set_content(path.clone(), Content::default());
            }
        }
    }

    /// The path for a new `name` + `extension` in `folder`, checking that
    /// `folder` is shown in the tree, `name` is allowed and nothing is there.
    async fn new_child(
        &self,
        folder: &VaultPath,
        name: &str,
        extension: &str,
    ) -> Result<VaultPath> {
        if !self.is_folder(folder) {
            return Err(Error::NotFound(folder.clone()));
        }
        check_name(name)?;
        let path = folder.join(&format!("{name}{extension}"))?;
        if self.storage.stat(&path).await?.is_some() {
            return Err(Error::AlreadyExists(path));
        }
        Ok(path)
    }

    /// Fails with [`Error::DuplicateName`] when the workspace settings block
    /// duplicate note names and a note other than `except` is named `name`.
    fn check_unique(&self, name: &str, except: Option<&VaultPath>) -> Result<()> {
        if self.settings.note_name_collisions != NameCollisions::Block {
            return Ok(());
        }
        let key = note_name_key(name);
        let existing = self.index.entries().iter().find(|(path, kind)| {
            **kind == NodeKind::Note && Some(*path) != except && name_key(path, &self.types) == key
        });
        match existing {
            Some((existing, _)) => Err(Error::DuplicateName {
                name: name.to_owned(),
                existing: existing.clone(),
            }),
            None => Ok(()),
        }
    }

    fn is_folder(&self, path: &VaultPath) -> bool {
        path.is_root() || self.index.kind(path) == Some(NodeKind::Folder)
    }

    /// Saves `text` as the note at `path`, creating the note (and its
    /// folders) when it does not exist yet. A byte order mark the file has
    /// stays, though `text` has none.
    pub async fn write_note(&mut self, path: &VaultPath, text: &str) -> Result<()> {
        if !self.types.is_note(path) || self.ignore.is_ignored(path) {
            return Err(Error::NotANote(path.clone()));
        }
        if let Some(NodeKind::Folder) = self.index.kind(path) {
            return Err(Error::NotANote(path.clone()));
        }
        let bytes = self.marked_as_before(path, text).await?;
        self.storage.write(path, &bytes).await?;
        self.index_folders_of(path);
        self.index_file(path, &bytes);
        Ok(())
    }

    /// The notes that import, include or read `path` directly (ADR-0024, issue
    /// #68): every note whose source has an `#import "<path>"`,
    /// `#include "<path>"` or a call such as `image("<path>")` or
    /// `csv("<path>")` that resolves to `path`, sorted.
    pub fn used_by(&self, path: &VaultPath) -> Vec<VaultPath> {
        self.index
            .notes()
            .iter()
            .filter(|(_, note)| note.dependencies.contains(path))
            .map(|(note, _)| note.clone())
            .collect()
    }

    /// Every note that depends on `path` directly or transitively (for
    /// re-rendering after an edit): with A importing B importing C, editing C
    /// invalidates both B and A. A folder stands for everything in it, whether
    /// or not it is there: what depends on it does when it goes or comes back.
    /// Sorted, without duplicates, never `path` itself, and safe on import
    /// cycles.
    pub fn dependents(&self, path: &VaultPath) -> Vec<VaultPath> {
        let mut users: HashMap<&VaultPath, Vec<&VaultPath>> = HashMap::new();
        for (note, index) in self.index.notes() {
            for dependency in &index.dependencies {
                users.entry(dependency).or_default().push(note);
            }
        }
        let mut seen = BTreeSet::new();
        let mut queue: Vec<&VaultPath> = users
            .keys()
            .copied()
            .filter(|dependency| dependency.starts_with(path))
            .collect();
        while let Some(current) = queue.pop() {
            for user in users.get(current).into_iter().flatten() {
                if seen.insert((*user).clone()) {
                    queue.push(user);
                }
            }
        }
        seen.remove(path);
        seen.into_iter().collect()
    }

    /// The headings in the note at `path` (issue #63): each `=` heading, with
    /// its text and, when it has one, its Typst label. Empty for a note
    /// without headings, and for anything that is not a note or not there —
    /// as with the alias index, an entry that outlived its note is never
    /// returned.
    pub fn note_headings(&self, path: &VaultPath) -> Vec<Heading> {
        self.index
            .notes()
            .get(path)
            .map(|note| note.headings.clone())
            .unwrap_or_default()
    }

    /// The notes with the names each can be found by, sorted by path: what
    /// quick open and link completion list, so without the hidden ones unless
    /// the workspace settings include them in search. It reads no files.
    pub fn list_notes(&self) -> Vec<NoteSummary> {
        self.index
            .notes()
            .iter()
            .filter(|(path, _)| self.offers(path))
            .map(|(path, note)| NoteSummary {
                path: path.clone(),
                title: self.title_of(path, note),
                aliases: self.aliases_of(path, note),
            })
            .collect()
    }

    /// The header of the note at `path`: its properties, and why they could
    /// not be read in full when they could not (the note still renders).
    pub async fn read_properties(&self, path: &VaultPath) -> Result<NoteHeader> {
        Ok(NoteHeader::parse_as(
            &self.read_note(path).await?,
            self.header_format(path),
        ))
    }

    /// Replaces the properties of the note at `path`, keeping the rest of
    /// its text as it is.
    pub async fn write_properties(
        &mut self,
        path: &VaultPath,
        properties: &Properties,
    ) -> Result<()> {
        let text = self.read_note(path).await?;
        let text = properties.write_as(&text, self.header_format(path))?;
        self.write_note(path, &text).await
    }

    /// Removes the clone position of what is at `path` from under `parent`, the
    /// exact folder or note path carried by the tree node's `cloneParent`: the
    /// entry in the settings of that folder (ADR-0043), and for a note every
    /// entry of its `parents` property that names that place (issue #69).
    /// The file stays at its home and no other property or clone changes.
    /// Fails with [`Error::NotFound`] when that position does not exist.
    pub async fn remove_clone(&mut self, path: &VaultPath, parent: &VaultPath) -> Result<()> {
        let was_in_folder = self.is_folder(parent) && self.show_no_more_in(path, parent).await?;
        match self.remove_parent(path, parent).await {
            Err(Error::NotFound(_)) if was_in_folder => Ok(()),
            done => done,
        }
    }

    /// Takes the entries that name `parent` out of the `parents` of the note at
    /// `path`.
    async fn remove_parent(&mut self, path: &VaultPath, parent: &VaultPath) -> Result<()> {
        if self.index.kind(path) != Some(NodeKind::Note) {
            return Err(Error::NotFound(path.clone()));
        }
        let text = self.read_note(path).await?;
        let mut properties =
            NoteHeader::parse_as(&text, self.header_format(path)).into_properties();
        let place = self.place(parent.clone());
        let is_position = |target: &str| {
            self.resolve_parent(path, target).as_ref() == Some(&place)
                && parent != path
                && path.parent().as_ref() != Some(parent)
        };
        let mut removed = false;
        match properties.get("parents").cloned() {
            Some(Value::String(target)) if is_position(&target) => {
                properties.remove("parents");
                removed = true;
            }
            Some(Value::List(items)) => {
                let kept: Vec<Value> = items
                    .into_iter()
                    .filter(|item| match item {
                        Value::String(target) if is_position(target) => {
                            removed = true;
                            false
                        }
                        _ => true,
                    })
                    .collect();
                if removed {
                    if kept.is_empty() {
                        properties.remove("parents");
                    } else {
                        properties.set("parents", Value::List(kept));
                    }
                }
            }
            _ => {}
        }
        if !removed {
            return Err(Error::NotFound(parent.clone()));
        }
        self.write_properties(path, &properties).await
    }

    /// The vault links in the note at `path`, in source order.
    pub async fn links(&self, path: &VaultPath) -> Result<Vec<Link>> {
        Ok(self.links_in(path, &self.read_note(path).await?))
    }

    /// The notes that link to the note at `path`, each by its path and sorted
    /// (issue #65): every note whose text carries a link that
    /// resolves to `path` (ADR-0021), however the target is written — a name,
    /// a path, or one with a `#heading` fragment. A link that resolves to
    /// several notes or to nothing points at none of them, a note that links
    /// to itself is not its own backlink, and only notes link: files never
    /// appear as backlinks.
    pub async fn backlinks(&self, path: &VaultPath) -> Result<Vec<VaultPath>> {
        Ok(self
            .index
            .notes()
            .iter()
            .filter(|(source, _)| *source != path)
            .filter(|(source, note)| {
                let mut links = note.links.iter();
                links.any(|link| self.leads_to(source, &link.target).as_ref() == Some(path))
            })
            .map(|(source, _)| source.clone())
            .collect())
    }

    /// The display title of the note at `path`: its `title` property, else
    /// its note name.
    pub async fn title(&self, path: &VaultPath) -> Result<String> {
        let header = self.read_properties(path).await?;
        let name = self.types.note_name(path).unwrap_or(path.name());
        Ok(header.title_or(name).to_owned())
    }
}

/// The folder that has what is put inside a folder or note.
enum FolderInside {
    There(VaultPath),
    /// That of a plain note, which has none until something is in it.
    New(VaultPath),
}

/// What is put inside a plain note.
#[derive(Clone, Copy)]
enum NewChild<'a> {
    Note {
        name: &'a str,
        template: Option<(&'a VaultPath, &'a TemplateValues)>,
    },
    Clone(&'a VaultPath),
}

/// Link resolution and target styling: pure index reads, with no `Storage`
/// bound, so they also run on a storage-less copy of the index — the
/// "after" index [`Vault::rewrites_for`] builds to preview a rename's or
/// move's effect on links (issue #67).
impl<S> Vault<S> {
    /// Records the file at `path`, which now holds `bytes`, in the index.
    fn index_file(&mut self, path: &VaultPath, bytes: &[u8]) {
        let note = self
            .types
            .is_note(path)
            .then(|| NoteIndex::read(path, &text_of(bytes), &self.types));
        self.index.insert_file(
            path.clone(),
            self.types.document_type(path).cloned(),
            Content {
                hash: Some(content_hash(bytes)),
                version: None,
            },
            note,
        );
        if is_spreadsheet(path) {
            self.index
                .set_sheet(path.clone(), SheetLinks::read(path, bytes));
        }
        if path.name() == FOLDER_FILE {
            self.index.set_folder(path, FolderSettings::read(bytes));
        }
    }

    /// Whether the note at `path` is a Markdown note (ADR-0031).
    fn is_markdown(&self, path: &VaultPath) -> bool {
        self.types.document_type(path) == Some(&DocumentType::markdown())
    }

    /// The vault links in `text`, the note at `path`: Typst `#link` calls in a
    /// Typst note; Markdown links and wikilinks in a Markdown note; the links of
    /// the elements in a drawing; and the wikilinks in the properties of each.
    fn links_in(&self, path: &VaultPath, text: &str) -> Vec<Link> {
        match self.header_format(path) {
            HeaderFormat::Markdown => extract_markdown_links(text),
            HeaderFormat::Drawing => match Drawing::parse(text) {
                Ok(Some(drawing)) => drawing.links(),
                _ => Vec::new(),
            },
            HeaderFormat::Typst => extract_links(text),
        }
    }

    /// Where the note at `path` keeps its properties.
    fn header_format(&self, path: &VaultPath) -> HeaderFormat {
        self.types
            .document_type(path)
            .map_or(HeaderFormat::Typst, HeaderFormat::of)
    }
}

/// A note as it is in storage.
struct StoredNote {
    /// Without a byte order mark, which the file has when it is `marked`.
    text: String,
    marked: bool,
    /// The hash of the file's bytes.
    hash: u64,
}

/// The plugins with a note type, and whether the vault's settings turn each on:
/// Markdown (ADR-0031) and Excalidraw (ADR-0038).
fn note_plugins(settings: &Settings) -> [bool; 2] {
    ["markdown", "excalidraw"].map(|id| settings.enabled_plugins.iter().any(|on| on == id))
}

/// Registers the note types of the plugins the settings turn on: Markdown
/// notes and drawings are notes only while their plugin is on (ADR-0029).
fn apply_plugin_types(types: &mut DocumentTypes, settings: &Settings) {
    // The default note type is the first one and is never unregistered:
    // Markdown gives the place back to Typst before it can leave, and the
    // vault's own choice is applied last.
    if *types.default_note_type() == DocumentType::markdown() {
        types.set_default_note_type(&DocumentType::typst());
    }
    // Anew, so that a drawing always comes last: a folder with both has the
    // Markdown note as its folder note.
    let note_types = [
        (DocumentType::markdown(), ".md"),
        (DocumentType::drawing(), ".excalidraw"),
    ];
    for ((document_type, extension), on) in note_types.into_iter().zip(note_plugins(settings)) {
        types.unregister_note_type(&document_type);
        if on {
            types.register_note_type(document_type, extension);
        }
    }
    // A drawing is made on purpose, never as the default.
    let default = &settings.default_note_type;
    if *default != DocumentType::typst() && *default != DocumentType::drawing() {
        types.set_default_note_type(&settings.default_note_type);
    }
}

/// A link target escaped for a Typst string literal: `\` doubles and `"`
/// quotes (issue #67).
fn escape_target(target: &str) -> String {
    let mut escaped = String::with_capacity(target.len());
    for ch in target.chars() {
        match ch {
            '\\' => escaped.push_str("\\\\"),
            '"' => escaped.push_str("\\\""),
            _ => escaped.push(ch),
        }
    }
    escaped
}

/// The name of a file that is no note without its extension, and that: `.env`
/// and `Makefile` have none.
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    }
}

/// `name` without the number it ends in, after a space: `Ideas` for `Ideas 2`.
fn without_number(name: &str) -> &str {
    match name.rsplit_once(' ') {
        Some((base, number))
            if !base.trim().is_empty()
                && !number.is_empty()
                && number.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            base
        }
        _ => name,
    }
}

/// Fails with [`Error::InvalidName`] when `name` breaks the note-name rules.
fn check_name(name: &str) -> Result<()> {
    match NameProblem::of(name) {
        Some(problem) => Err(Error::InvalidName {
            name: name.to_owned(),
            problem,
        }),
        None => Ok(()),
    }
}

/// A note and the names it can be found by ([`Vault::list_notes`]).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct NoteSummary {
    pub path: VaultPath,
    /// Its `title` property; `None` when it has none.
    pub title: Option<String>,
    pub aliases: Vec<String>,
}

/// What an index sweep found changed outside Rocky, as index deltas: paths,
/// never file bytes. The watcher hands these through the client, and the UI
/// refreshes its tree and open notes from them.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct IndexDelta {
    /// Paths storage holds but the index did not: created outside Rocky.
    pub added: Vec<VaultPath>,
    /// Paths the index held but storage no longer does: deleted outside
    /// Rocky. A deleted folder is listed with everything inside it.
    pub removed: Vec<VaultPath>,
    /// Paths whose content changed outside Rocky (notes, by content hash).
    pub changed: Vec<VaultPath>,
}

impl IndexDelta {
    /// Whether nothing changed.
    pub fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty() && self.changed.is_empty()
    }
}

/// A file's content hash: FNV-1a over its bytes. Keys the text in
/// `.rocky/search-text.json`, so it must stay the same.
fn content_hash(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}
