use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use futures_util::future::join_all;

use crate::dependencies::{module_name_to_keep, path_like, resolve_dependency};
use crate::headings::{Heading, match_heading};
use crate::ignore::IgnoreRules;
use crate::index::{Content, Index, NoteIndex};
use crate::links::{
    Link, LinkSyntax, Resolution, ResolvedLink, Target, extract_links, has_url_scheme,
    join_relative, relative_target,
};
use crate::markdown::{address, extract_markdown_links, match_markdown_heading, percent_encode};
use crate::search::{SearchResult, search_note, search_pages};
use crate::search_text::{SearchText, hash_key};
use crate::settings::{LinkTargetStyle, MarkdownLinks, settings_path};
use crate::text::{bytes_of, is_marked, text_of};
use crate::trash::{self, TrashEntry};
use crate::tree::{self, NodeKind, TreeNode, name_key, note_name_key};
use crate::{
    DirEntry, DocumentType, DocumentTypes, EntryKind, Error, FileVersion, HeaderFormat,
    NameCollisions, NameProblem, NoteHeader, Properties, Result, Settings, Storage, Value,
    VaultPath,
};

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

/// A link rewrite a rename or move would make (issue #67): the link in the
/// note at `note` — at its path AFTER the operation — whose target text at
/// `range` changes from `old_target` to `new_target`. An entry of the note's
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
    /// Whether the notes were read since the vault was listed.
    indexed: bool,
    /// The hashes of what was read of files before then, to notice when the
    /// index then finds something else in them.
    read_early: Mutex<HashMap<VaultPath, u64>>,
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
        Ok(vault)
    }

    /// Opens the vault kept in `storage` without reading its notes yet, which
    /// is most of the work where storage is slow, as in a browser. The first
    /// sweep reads them: call [`Vault::sweep_step`] until it is done.
    ///
    /// Until then the tree has every folder and file but no clones, files can
    /// be read, written and created, and the vault does not know yet what the
    /// notes say: their titles, aliases, headings and links. The first sweep
    /// reports, besides what changed since the files were listed or read, a
    /// delta without any paths when the tree got clones.
    pub async fn open_listed(storage: S) -> Result<Self> {
        let mut vault = Self::unlisted(storage, DocumentTypes::default()).await?;
        let mut folders = vec![VaultPath::ROOT];
        while !folders.is_empty() {
            let now = folders.split_off(folders.len().saturating_sub(READS));
            let listings = join_all(now.iter().map(|folder| vault.storage.list_names(folder)));
            for (folder, listing) in now.iter().zip(listings.await) {
                let listing = match listing {
                    // Deleted since its parent was listed.
                    Err(Error::NotFound(_)) if !folder.is_root() => {
                        vault.index.remove(folder);
                        continue;
                    }
                    listing => listing?,
                };
                for found in vault.indexable(folder, listing)? {
                    if found.kind == NodeKind::Folder {
                        folders.push(found.path.clone());
                        vault.index.insert_folder(found.path);
                        continue;
                    }
                    let note = (found.kind == NodeKind::Note).then(NoteIndex::default);
                    vault.index.insert_file(
                        found.path,
                        found.document_type,
                        Content::default(),
                        note,
                    );
                }
            }
        }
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
            indexed: false,
            read_early: Mutex::default(),
        })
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
            || markdown_enabled(&settings) != markdown_enabled(&self.settings);
        self.settings = settings;
        self.has_settings = true;
        apply_plugin_types(&mut self.types, &self.settings);
        if rescan {
            self.ignore = IgnoreRules::new(&self.settings.ignore);
            self.index = self.index.emptied();
            self.rescan().await?;
        }
        Ok(())
    }

    /// Reconciles the index with storage (the snapshot-and-diff reconciler of
    /// ADR-0004) and reports what changed since the index was last in step as
    /// an [`IndexDelta`]: paths, never file bytes. `None` when nothing changed.
    ///
    /// It lists every folder but reads only the files whose
    /// [`FileVersion`] is new, so a sweep of a large vault that nobody touched
    /// costs little. When it fails the index stays as it was, and the next
    /// sweep reports what this one would have.
    ///
    /// It holds the vault until it is done; the watcher uses
    /// [`Vault::sweep_step`], which does not.
    pub async fn rescan(&mut self) -> Result<Option<IndexDelta>> {
        self.sweep = None;
        loop {
            if let SweepStep::Done(delta) = self.step(BATCH).await? {
                return Ok(delta);
            }
        }
    }

    /// Does the next small part of the watcher's sweep: [`Vault::rescan`], in
    /// steps. A whole sweep of a large vault can take seconds, so the watcher
    /// lets waiting calls go first between two steps. What Rocky itself changes
    /// meanwhile is left as it is, for the next sweep to look at.
    pub async fn sweep_step(&mut self) -> Result<SweepStep> {
        // Nothing that needs the notes is answered before they are all read.
        self.step(if self.indexed { READS } else { FIRST_READS })
            .await
    }

    /// Lists a few folders, or reads up to `files` files, or, once there is
    /// nothing left of either, brings the index up to date. A step that fails
    /// ends its sweep.
    async fn step(&mut self, files: usize) -> Result<SweepStep> {
        let mut sweep = match self.sweep.take() {
            Some(sweep) => sweep,
            None => {
                self.index.track_edits();
                Sweep::default()
            }
        };
        if !sweep.folders.is_empty() {
            let first = sweep.folders.len().saturating_sub(LISTS);
            let folders = sweep.folders.split_off(first);
            let listings = join_all(folders.iter().map(|folder| self.listing(folder))).await;
            for (folder, listing) in folders.iter().zip(listings) {
                self.list_into(&mut sweep, folder, listing)?;
            }
        } else if !sweep.behind.is_empty() {
            let rest = sweep.behind.split_off(files.min(sweep.behind.len()));
            let batch = std::mem::replace(&mut sweep.behind, rest);
            self.read_into(&mut sweep, batch).await?;
        } else {
            return Ok(SweepStep::Done(self.finish(sweep)));
        }
        self.sweep = Some(sweep);
        Ok(SweepStep::More)
    }

    /// Adds what storage holds in `folder`, its `listing`.
    fn list_into(
        &self,
        sweep: &mut Sweep,
        folder: &VaultPath,
        listing: Result<Vec<Found>>,
    ) -> Result<()> {
        let listing = match listing {
            // Deleted since its parent was listed.
            Err(Error::NotFound(_)) if !folder.is_root() => {
                sweep.seen.remove(folder);
                return Ok(());
            }
            listing => listing?,
        };
        for found in listing {
            sweep.seen.insert(found.path.clone());
            if found.kind == NodeKind::Folder {
                sweep.folders.push(found.path.clone());
            }
            if !self.is_current(&found) {
                sweep.behind.push(found);
            }
        }
        Ok(())
    }

    /// What storage holds directly in `folder` that belongs in the index.
    async fn listing(&self, folder: &VaultPath) -> Result<Vec<Found>> {
        self.indexable(folder, self.storage.list(folder).await?)
    }

    /// Those of `entries`, in `folder`, that belong in the index.
    fn indexable(&self, folder: &VaultPath, entries: Vec<DirEntry>) -> Result<Vec<Found>> {
        let mut listing = Vec::new();
        for entry in entries {
            let path = folder.join(&entry.name)?;
            if self.ignore.is_ignored(&path) {
                continue;
            }
            let (kind, document_type) = match entry.kind {
                EntryKind::Folder => (NodeKind::Folder, None),
                EntryKind::File => (
                    self.file_kind(&path),
                    self.types.document_type(&path).cloned(),
                ),
            };
            listing.push(Found {
                path,
                kind,
                document_type,
                version: entry.version,
            });
        }
        Ok(listing)
    }

    /// Reads what the index needs of `files`.
    async fn read_into(&self, sweep: &mut Sweep, files: Vec<Found>) -> Result<()> {
        let mut bytes = Vec::with_capacity(files.len());
        let at_once = if self.indexed { READS } else { FIRST_READS };
        for files in files.chunks(at_once) {
            bytes.extend(join_all(files.iter().map(|file| self.read_found(file))).await);
        }
        let mut read = Vec::with_capacity(files.len());
        for (file, bytes) in files.into_iter().zip(bytes) {
            match bytes? {
                Read::Bytes(bytes) => read.push((file, Some(bytes))),
                Read::NotNeeded => read.push((file, None)),
                Read::Gone => {
                    sweep.seen.remove(&file.path);
                }
            }
        }
        for mut update in read_files(read, &self.types) {
            // Not kept until the end only to be dropped there.
            // It takes the place of the text kept now.
            let replaced = self.index.notes().get(&update.file.path);
            sweep.replaced_size += replaced.map_or(0, NoteIndex::text_size);
            if let Some(note) = &mut update.note {
                let more = sweep.text_size + note.text_size();
                if !self
                    .index
                    .has_room_for_text(more.saturating_sub(sweep.replaced_size))
                {
                    note.text = None;
                }
                sweep.text_size += note.text_size();
            }
            sweep.updates.push(update);
        }
        Ok(())
    }

    /// Brings the index up to date with what the sweep found, and reports
    /// what that changed.
    fn finish(&mut self, sweep: Sweep) -> Option<IndexDelta> {
        // Whatever Rocky did to these since the sweep began is newer than what
        // the sweep saw of them, and of what is inside them.
        let edited = self.index.take_edits();
        let newer = |path: &VaultPath| {
            !edited.is_empty()
                && std::iter::successors(Some(path.clone()), VaultPath::parent)
                    .any(|path| edited.contains(&path))
        };
        // Writing a file brings back the folders it is in.
        let holds_edits: BTreeSet<VaultPath> = edited
            .iter()
            .filter(|path| self.index.kind(path).is_some())
            .flat_map(|path| std::iter::successors(path.parent(), VaultPath::parent))
            .collect();
        let mut delta = IndexDelta {
            removed: self
                .index
                .entries()
                .keys()
                .filter(|entry| {
                    !sweep.seen.contains(entry) && !newer(entry) && !holds_edits.contains(entry)
                })
                .cloned()
                .collect(),
            ..IndexDelta::default()
        };
        for path in &delta.removed {
            self.index.remove(path);
        }
        let first = !std::mem::replace(&mut self.indexed, true);
        let mut read_early = std::mem::take(
            self.read_early
                .get_mut()
                .unwrap_or_else(PoisonError::into_inner),
        );
        let mut updates = sweep.updates;
        // What was deleted since it was listed is no longer seen.
        updates
            .retain(|update| sweep.seen.contains(&update.file.path) && !newer(&update.file.path));
        for update in &updates {
            self.index.drop_text(&update.file.path);
        }
        for Update { file, hash, note } in updates {
            let path = &file.path;
            let old = self.index.content(path);
            match self.index.kind(path) {
                None => delta.added.push(path.clone()),
                Some(kind) if kind != file.kind => delta.changed.push(path.clone()),
                Some(_) => {
                    let known = old.hash.or_else(|| read_early.remove(path));
                    let changed = match (known, hash) {
                        (Some(old), Some(new)) => old != new,
                        // Never read before: go by the version, unless Rocky
                        // moved the file since and there is none.
                        _ => match (old.version, file.version) {
                            (Some(old), Some(new)) => !old.same_content(&new),
                            _ => false,
                        },
                    };
                    if changed {
                        delta.changed.push(path.clone());
                    }
                }
            }
            let content = Content {
                hash,
                version: file.version,
            };
            match file.kind {
                NodeKind::Folder => self.index.insert_folder(file.path),
                _ => self
                    .index
                    .insert_file(file.path, file.document_type, content, note),
            }
        }
        delta.added.sort();
        delta.changed.sort();
        let clones = first
            && self
                .index
                .notes()
                .values()
                .any(|note| !note.parents.is_empty());
        (clones || !delta.is_empty()).then_some(delta)
    }

    async fn read_found(&self, file: &Found) -> Result<Read> {
        if !self.needs_reading(file) {
            return Ok(Read::NotNeeded);
        }
        let bytes = self.storage.read(&file.path).await?;
        Ok(bytes.map_or(Read::Gone, Read::Bytes))
    }

    /// Whether the index already has `found` as it is now.
    fn is_current(&self, found: &Found) -> bool {
        self.index.kind(&found.path) == Some(found.kind)
            && (found.kind == NodeKind::Folder
                || found.version.is_some_and(|version| {
                    version.settled
                        && self.index.content(&found.path).version == Some(version)
                        && !self.index.could_keep_text(&found.path, version.size)
                }))
    }

    /// Whether the index needs the bytes of `file`. Notes are read for what
    /// they say; other files can be large, and are only read where their
    /// version is not enough to notice a change or their hash is in use.
    fn needs_reading(&self, file: &Found) -> bool {
        match file.kind {
            NodeKind::Folder => false,
            NodeKind::Note => true,
            NodeKind::File => {
                !file.version.is_some_and(|version| version.settled)
                    || self.index.hash(&file.path).is_some()
                    || self.early_reads().contains_key(&file.path)
                    || file
                        .document_type
                        .as_ref()
                        .is_some_and(|found| self.search_text.has(found.as_str()))
            }
        }
    }

    fn early_reads(&self) -> std::sync::MutexGuard<'_, HashMap<VaultPath, u64>> {
        self.read_early
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Remembers what the file at `path` was when it was first read, when the
    /// index has yet to look at it: whoever read it then may still show it.
    fn note_read(&self, path: &VaultPath, bytes: &[u8]) {
        if !self.indexed {
            self.early_reads()
                .entry(path.clone())
                .or_insert_with(|| content_hash(bytes));
        }
    }

    fn file_kind(&self, path: &VaultPath) -> NodeKind {
        if self.types.is_note(path) {
            NodeKind::Note
        } else {
            NodeKind::File
        }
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
    /// folder tree plus the extra note positions declared by `parents`.
    pub fn tree(&self) -> TreeNode {
        tree::build(self.index.entries(), &self.clone_edges(), &self.types)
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
        self.storage.write(&path, b"").await?;
        self.index_file(&path, b"");
        Ok(path)
    }

    /// Creates an empty note named `name` as a child of `parent`, which may
    /// be a folder or any note (ADR-0025). A plain note `X.typ` is turned
    /// into the folder note `X/X.typ` first, so the child is created in
    /// `X/`; a folder note's children go in its folder. Nothing moves when
    /// the child can't be created. The parent's own `parents` follow its move;
    /// the links to it and in it are for [`Vault::apply_link_rewrites`].
    pub async fn create_child_note(&mut self, parent: &VaultPath, name: &str) -> Result<ChildNote> {
        let folder = match self.index.kind(parent) {
            Some(NodeKind::Folder) => parent.clone(),
            Some(NodeKind::Note) if self.is_folder_note(parent) => {
                parent.parent().unwrap_or(VaultPath::ROOT)
            }
            Some(NodeKind::Note) => {
                let stem = self.types.note_name(parent).unwrap_or(parent.name());
                let folder = parent.parent().unwrap_or(VaultPath::ROOT).join(stem)?;
                return self.create_child_of_plain_note(parent, folder, name).await;
            }
            Some(NodeKind::File) => return Err(Error::NotANote(parent.clone())),
            None if parent.is_root() => VaultPath::ROOT,
            None => return Err(Error::NotFound(parent.clone())),
        };
        let path = self.create_note(&folder, name).await?;
        Ok(ChildNote {
            path,
            parent: parent.clone(),
            rewrites: Vec::new(),
        })
    }

    async fn create_child_of_plain_note(
        &mut self,
        parent: &VaultPath,
        folder: VaultPath,
        name: &str,
    ) -> Result<ChildNote> {
        check_name(name)?;
        let moved = folder.join(parent.name())?;
        let path = folder.join(&format!("{name}{}", self.types.default_extension()))?;
        for taken in [&moved, &path] {
            if self.storage.stat(taken).await?.is_some() {
                return Err(Error::AlreadyExists(taken.clone()));
            }
        }
        if path == moved {
            return Err(Error::AlreadyExists(path));
        }
        self.check_unique(name, None)?;
        let moves = [(parent.clone(), moved.clone())];
        let mut after = self.planned_index(&moves);
        // The child can have the name of a note that the parent links to.
        after.index_file(&path, b"");
        let rehomed = self.rehomed(parent, &moves, &after).await?;
        // The `parents` of other notes go on naming the parent by its old path.
        let mut rewrites = self
            .rewrites_for(&moves, &after, |source, link, old| {
                !matches!(link.syntax, LinkSyntax::Parent(_)) && (source == parent || old == parent)
            })
            .await?;
        match self.storage.stat(&folder).await? {
            None => {
                self.storage.create_folder(&folder).await?;
                self.index.make_folder(folder.clone());
            }
            Some(stat) if stat.kind == EntryKind::Folder && self.is_folder(&folder) => {}
            Some(_) => return Err(Error::AlreadyExists(folder)),
        }
        // First, so that nothing has moved when there is no room for it.
        let path = self.create_note(&folder, name).await?;
        self.move_entry(parent, &moved).await?;
        if let Some((text, ranges)) = rehomed {
            if let Err(error) = self.write_note(&moved, &text).await {
                self.move_entry(&moved, parent).await?;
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

    /// Renames a note, folder, or Internet Shortcut, returning its new path.
    /// Notes and shortcuts take a name without their extension. A folder and
    /// its folder note (ADR-0022) are renamed together.
    pub async fn rename(&mut self, path: &VaultPath, name: &str) -> Result<VaultPath> {
        let moves = self.rename_moves(path, name).await?;
        let kind = self.index.kind(path);
        for (from, to) in &moves {
            self.move_entry(from, to).await?;
        }
        Ok(match (kind, moves.first(), moves.last()) {
            // A folder's new path is its own move's destination; a note's
            // new path is the last move's — a folder note's ends up inside
            // the renamed folder.
            (Some(NodeKind::Folder), Some((_, to)), _) => to.clone(),
            (_, _, Some((_, to))) => to.clone(),
            _ => path.clone(),
        })
    }

    /// The moves [`Vault::rename`] would make, in order: what it plans to
    /// pass to [`Vault::move_entry`], with the same validation and errors
    /// (issue #67). Empty when the rename changes nothing.
    pub async fn rename_moves(
        &self,
        path: &VaultPath,
        name: &str,
    ) -> Result<Vec<(VaultPath, VaultPath)>> {
        let kind = match self.index.kind(path) {
            Some(kind) => kind,
            None => return Err(Error::NotFound(path.clone())),
        };
        if kind == NodeKind::File {
            let Some((stem, extension)) = path.name().rsplit_once('.') else {
                return Err(Error::NotANote(path.clone()));
            };
            if !extension.eq_ignore_ascii_case("url") {
                return Err(Error::NotANote(path.clone()));
            }
            check_name(name)?;
            if stem == name {
                return Ok(Vec::new());
            }
            let parent = path.parent().unwrap_or(VaultPath::ROOT);
            let target = self
                .new_child(&parent, name, &format!(".{extension}"))
                .await?;
            return Ok(vec![(path.clone(), target)]);
        }
        check_name(name)?;
        let folder = match kind {
            NodeKind::Folder => Some(path.clone()),
            _ if self.is_folder_note(path) => path.parent(),
            _ => None,
        };
        let Some(folder) = folder else {
            let extension = self
                .types
                .extension(path)
                .ok_or_else(|| Error::NotANote(path.clone()))?
                .to_owned();
            if path.name() == format!("{name}{extension}") {
                return Ok(Vec::new());
            }
            let parent = path.parent().unwrap_or(VaultPath::ROOT);
            let target = self.new_child(&parent, name, &extension).await?;
            self.check_unique(name, Some(path))?;
            return Ok(vec![(path.clone(), target)]);
        };
        if folder.name() == name {
            return Ok(Vec::new());
        }
        let note = self.folder_note(&folder);
        let parent = folder.parent().unwrap_or(VaultPath::ROOT);
        let target = self.new_child(&parent, name, "").await?;
        if let Some(note) = &note {
            self.check_unique(name, Some(note))?;
        }
        let note_extension = note
            .as_ref()
            .and_then(|note| self.types.extension(note))
            .unwrap_or_default();
        let renamed_note = format!("{name}{note_extension}");
        if note.is_some() {
            // The note's new name must be free inside the folder too.
            let inside = folder.join(&renamed_note)?;
            if self.storage.stat(&inside).await?.is_some() {
                return Err(Error::AlreadyExists(inside));
            }
        }
        let mut moves = vec![(folder, target.clone())];
        let Some(note) = note else {
            return Ok(moves);
        };
        let moved = target.join(note.name())?;
        let note_target = target.join(&renamed_note)?;
        moves.push((moved, note_target));
        Ok(moves)
    }

    /// Moves the note, file or folder at `path` into `folder`, and returns
    /// its new path. A note keeps its name, so its file keeps its name too.
    /// A folder and its folder note (ADR-0022) move together, whichever of
    /// the two is moved. Fails with [`Error::InvalidPath`] for the root or a
    /// folder moved into itself or inside it, [`Error::NotFound`] when the
    /// entry or the folder is not in the tree, and
    /// [`Error::AlreadyExists`] when the move would land on a taken path.
    /// Moving where the entry already is changes nothing.
    pub async fn move_to(&mut self, path: &VaultPath, folder: &VaultPath) -> Result<VaultPath> {
        let moves = self.move_moves(path, folder).await?;
        let kind = self.index.kind(path);
        let pair = matches!(kind, Some(NodeKind::Folder)) || self.is_folder_note(path);
        for (from, to) in &moves {
            self.move_entry(from, to).await?;
        }
        Ok(match moves.last() {
            // A folder note's new path is inside the folder it moved into.
            Some((_, to)) if pair && kind == Some(NodeKind::Note) => to.join(&format!(
                "{}{}",
                to.name(),
                self.types.extension(path).unwrap_or_default()
            ))?,
            Some((_, to)) => to.clone(),
            None => path.clone(),
        })
    }

    /// The move [`Vault::move_to`] would make, with the same validation and
    /// errors (issue #67). Empty when the move changes nothing.
    pub async fn move_moves(
        &self,
        path: &VaultPath,
        folder: &VaultPath,
    ) -> Result<Vec<(VaultPath, VaultPath)>> {
        if path.is_root() {
            return Err(Error::InvalidPath(path.to_string()));
        }
        let kind = match self.index.kind(path) {
            Some(kind) => kind,
            None => return Err(Error::NotFound(path.clone())),
        };
        if !self.is_folder(folder) {
            return Err(Error::NotFound(folder.clone()));
        }
        // A folder and its folder note (ADR-0022) move together, whichever
        // of the two is moved: the pair never splits.
        let pair = matches!(kind, NodeKind::Folder) || self.is_folder_note(path);
        let moved = if pair && kind == NodeKind::Note {
            path.parent().unwrap_or(VaultPath::ROOT)
        } else {
            path.clone()
        };
        if pair && folder.starts_with(&moved) {
            return Err(Error::InvalidPath(moved.to_string()));
        }
        let target = folder.join(moved.name())?;
        if target == moved {
            return Ok(Vec::new());
        }
        if self.storage.stat(&target).await?.is_some() {
            return Err(Error::AlreadyExists(target));
        }
        Ok(vec![(moved, target)])
    }

    /// The link rewrites [`Vault::rename`] would make (issue #67): planned,
    /// not applied — see [`Vault::apply_link_rewrites`]. Empty when the
    /// rename changes nothing or breaks no link.
    pub async fn rename_rewrites(&self, path: &VaultPath, name: &str) -> Result<Vec<LinkRewrite>> {
        let moves = self.rename_moves(path, name).await?;
        self.planned_rewrites(&moves).await
    }

    /// The link rewrites [`Vault::move_to`] would make (issue #67): planned,
    /// not applied — see [`Vault::apply_link_rewrites`]. Empty when the move
    /// changes nothing or breaks no link.
    pub async fn move_rewrites(
        &self,
        path: &VaultPath,
        folder: &VaultPath,
    ) -> Result<Vec<LinkRewrite>> {
        let moves = self.move_moves(path, folder).await?;
        self.planned_rewrites(&moves).await
    }

    /// Every link rewrite the operation with these moves would make.
    async fn planned_rewrites(&self, moves: &[(VaultPath, VaultPath)]) -> Result<Vec<LinkRewrite>> {
        if moves.is_empty() {
            return Ok(Vec::new());
        }
        let after = self.planned_index(moves);
        self.rewrites_for(moves, &after, |_, _, _| true).await
    }

    /// The link rewrites the operation with these moves would make: for
    /// every note's every link that resolves now, the change from its old
    /// target to the target that still points at the same note after the
    /// moves — only when the old target would no longer resolve. The
    /// `after` index is a storage-less `Vault<()>` built from `self`'s
    /// index with every key remapped through the moves (issue #67). `wanted`
    /// tells which links count, by their note, themselves and what they
    /// point at now.
    async fn rewrites_for(
        &self,
        moves: &[(VaultPath, VaultPath)],
        after: &Vault<()>,
        wanted: impl Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Result<Vec<LinkRewrite>> {
        // The index says which notes to read: most have no link the moves
        // break.
        let broken: Vec<(&VaultPath, Vec<LinkRewrite>)> = self
            .index
            .notes()
            .iter()
            .map(|(source, note)| {
                (
                    source,
                    self.broken_links(source, note, moves, after, &wanted),
                )
            })
            .filter(|(_, broken)| !broken.is_empty())
            .collect();
        let mut rewrites = Vec::new();
        for broken in broken.chunks(READS) {
            let notes = join_all(broken.iter().map(|(source, _)| self.read_stored(source))).await;
            for ((source, broken), stored) in broken.iter().zip(notes) {
                // A note that cannot be read does not stop the rename:
                // applying its rewrites reports it.
                match stored.map(|stored| self.note_index(source, &stored)) {
                    Ok(Cow::Owned(note)) => {
                        rewrites.extend(self.broken_links(source, &note, moves, after, &wanted));
                    }
                    _ => rewrites.extend_from_slice(broken),
                }
            }
        }
        Ok(rewrites)
    }

    /// What `stored`, the note at `path`, says: as the index has it, unless the
    /// file changed since.
    fn note_index(&self, path: &VaultPath, stored: &StoredNote) -> Cow<'_, NoteIndex> {
        match self.index.notes().get(path) {
            Some(note) if self.index.hash(path) == Some(stored.hash) => Cow::Borrowed(note),
            _ => Cow::Owned(NoteIndex::read(path, &stored.text, &self.types)),
        }
    }

    /// The rewrites of the `wanted` links and `parents` of `note`, at
    /// `source`, that `moves` would break, given the index `after` them.
    fn broken_links(
        &self,
        source: &VaultPath,
        note: &NoteIndex,
        moves: &[(VaultPath, VaultPath)],
        after: &Vault<()>,
        wanted: &dyn Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Vec<LinkRewrite> {
        let mut rewrites = Vec::new();
        let source_after = map_through_moves(moves, source);
        for link in note.targets() {
            if link.syntax == LinkSyntax::TypstPath {
                rewrites.extend(self.broken_path(source, &source_after, link, moves, wanted));
                continue;
            }
            let Some(old) = self.follow(source, link) else {
                continue;
            };
            if !wanted(source, link, &old) {
                continue;
            }
            let mut old_after = map_through_moves(moves, &old);
            if matches!(link.syntax, LinkSyntax::Parent(_)) {
                old_after = after.place(old_after);
            }
            if after.follow(&source_after, link).as_ref() == Some(&old_after)
                && !self.loses_name(link, &old, &old_after)
            {
                continue;
            }
            let new_target = if matches!(link.syntax, LinkSyntax::Parent(_)) {
                after.parent_target(&source_after, &old_after)
            } else {
                let mut target = after.link_target_as(&source_after, &old_after, link.syntax);
                if let Some((_, fragment)) = link.target.split_once('#') {
                    target.push('#');
                    target.push_str(fragment);
                }
                target
            };
            rewrites.push(LinkRewrite {
                note: source_after.clone(),
                range: link.range.clone(),
                old_target: link.target.clone(),
                new_target,
            });
        }
        rewrites
    }

    /// The rewrite of `link`, a file that the Typst note at `source` names by
    /// path, when `moves` break it. Typst goes by the path alone, so no index
    /// is needed to tell where it points after them.
    fn broken_path(
        &self,
        source: &VaultPath,
        source_after: &VaultPath,
        link: &Link,
        moves: &[(VaultPath, VaultPath)],
        wanted: &dyn Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Option<LinkRewrite> {
        let old = resolve_dependency(source, &link.target)?;
        let old_after = map_through_moves(moves, &old);
        if (source == source_after && old == old_after)
            || resolve_dependency(source_after, &link.target).as_ref() == Some(&old_after)
        {
            return None;
        }
        // The index does not list ignored files, which may well be there.
        let exists = matches!(self.index.kind(&old), Some(NodeKind::Note | NodeKind::File))
            || self.ignore.is_ignored(&old);
        (exists && wanted(source, link, &old)).then(|| LinkRewrite {
            note: source_after.clone(),
            range: link.range.clone(),
            old_target: link.target.clone(),
            new_target: path_like(&link.target, source_after, &old_after),
        })
    }

    /// Whether `link` has the name of `old` and not of `new`, its path after
    /// a move: it may still work, as an alias or in another case, but a note
    /// that gets the old name would take the link over.
    fn loses_name(&self, link: &Link, old: &VaultPath, new: &VaultPath) -> bool {
        if old == new {
            return false;
        }
        let mut name = match link.syntax {
            LinkSyntax::Parent(_) => link.target.as_str(),
            _ => Target::parse(&link.target).path,
        };
        while let Some(rest) = ["/", "./", "../"].iter().find_map(|p| name.strip_prefix(p)) {
            name = rest;
        }
        let names = |path: &VaultPath| {
            let path = path.as_str();
            ends_with(path, name)
                || self
                    .types
                    .note_stem(path)
                    .is_some_and(|stem| ends_with(stem, name))
        };
        !name.is_empty() && names(old) && !names(new)
    }

    /// The index as it would be after `moves`: every indexed path remapped
    /// through the moves, in order, on a storage-less `Vault<()>` used only
    /// for link resolution and target styling (issue #67).
    fn planned_index(&self, moves: &[(VaultPath, VaultPath)]) -> Vault<()> {
        let mut index = self.index.mapped(|path| map_through_moves(moves, path));
        // A plain note that gets a child moves into a folder made for it.
        for (_, to) in moves {
            if let Some(folder) = to.parent().filter(|folder| !folder.is_root()) {
                index.insert_folder(folder);
            }
        }
        Vault {
            storage: (),
            settings: self.settings.clone(),
            has_settings: self.has_settings,
            ignore: IgnoreRules::new(&self.settings.ignore),
            types: self.types.clone(),
            index,
            search_text: SearchText::default(),
            saved_text: 0,
            unsaved_text: 0,
            sweep: None,
            indexed: self.indexed,
            read_early: Mutex::default(),
        }
    }

    /// Applies link rewrites (issue #67): each note's links are rewritten in
    /// place and written back, many notes at a time, and the index follows.
    /// Each note is replaced whole, as with any save, so stopping halfway
    /// leaves some notes with their old links and none damaged. Only the targets change, and a note is written only when it
    /// then reads as it should: every rewritten link points at its new target
    /// and every other link is as it was.
    ///
    /// Links that still have the old target afterwards are reported with
    /// [`Error::LinksNotUpdated`], once every other link is updated: their
    /// note could not be read or written, the link moved in it meanwhile, or
    /// its syntax cannot hold the new name (`[[a [b]]]`). One edited away
    /// meanwhile is skipped.
    pub async fn apply_link_rewrites(&mut self, rewrites: &[LinkRewrite]) -> Result<()> {
        let mut by_note: BTreeMap<&VaultPath, Vec<&LinkRewrite>> = BTreeMap::new();
        for rewrite in rewrites {
            by_note.entry(&rewrite.note).or_default().push(rewrite);
        }
        let by_note: Vec<_> = by_note.into_iter().collect();
        let importers = self.importers();
        let (mut links, mut notes, mut cause) = (0, Vec::new(), None);
        for by_note in by_note.chunks(READS) {
            let done = join_all(
                by_note
                    .iter()
                    .map(|(note, rewrites)| self.rewrite_note(note, rewrites, &importers)),
            )
            .await;
            for ((path, rewrites), done) in by_note.iter().zip(done) {
                let left = match done {
                    Ok((left, written)) => {
                        if let Some((hash, note)) = written {
                            let content = Content {
                                hash: Some(hash),
                                version: None,
                            };
                            let document_type = self.types.document_type(path).cloned();
                            self.index.insert_file(
                                (*path).clone(),
                                document_type,
                                content,
                                Some(note),
                            );
                        }
                        left
                    }
                    Err(error) => {
                        cause.get_or_insert_with(|| error.to_string());
                        rewrites.len()
                    }
                };
                if left > 0 {
                    links += left;
                    notes.push((*path).clone());
                }
            }
        }
        if links > 0 {
            return Err(Error::LinksNotUpdated {
                links,
                notes,
                cause,
            });
        }
        Ok(())
    }

    /// Applies `rewrites` to the note at `path` in storage. Returns how many
    /// of its links still have an old target and, when the note was written,
    /// the hash of its new text and what it says, for the index.
    async fn rewrite_note(
        &self,
        path: &VaultPath,
        rewrites: &[&LinkRewrite],
        importers: &Importers,
    ) -> Result<(usize, Option<(u64, NoteIndex)>)> {
        let stored = self.read_stored(path).await?;
        let mut note = self.note_index(path, &stored);
        let StoredNote {
            mut text, marked, ..
        } = stored;
        // Links by reference share one target, and so one rewrite. The last
        // goes first, so the ranges before it stay right.
        let current: BTreeMap<usize, &LinkRewrite> = rewrites
            .iter()
            .filter(|rewrite| {
                note.targets()
                    .any(|link| link.range == rewrite.range && link.target == rewrite.old_target)
            })
            .map(|rewrite| (rewrite.range.start, *rewrite))
            .collect();
        let current: Vec<&LinkRewrite> = current.into_values().rev().collect();
        // The links whose rewrite is done, by their place among the links,
        // which stays the same.
        let mut done = vec![false; note.targets().count()];
        let mut applied = Vec::new();
        // All at once, or, when that does not read back, those that do.
        let mut tries = vec![current.as_slice()];
        while let Some(rewrites) = tries.pop() {
            let Some(rewritten) = self.rewritten(path, &text, &note, rewrites, importers) else {
                if rewrites.len() > 1 {
                    tries.extend(rewrites.chunks(1).rev());
                }
                continue;
            };
            for (done, link) in done.iter_mut().zip(note.targets()) {
                *done |= rewrites.iter().any(|rewrite| rewrite.range == link.range);
            }
            applied.extend(rewrites.iter().map(|rewrite| rewrite.range.clone()));
            (text, note) = (rewritten.0, Cow::Owned(rewritten.1));
        }
        // A link may have an old target and not be one of those to update, as
        // when it was ambiguous: no more are left than rewrites are.
        let mut unapplied: Vec<&str> = rewrites
            .iter()
            .filter(|rewrite| {
                rewrite.new_target != rewrite.old_target && !applied.contains(&rewrite.range)
            })
            .map(|rewrite| rewrite.old_target.as_str())
            .collect();
        let mut left = 0;
        for (link, _) in note.targets().zip(&done).filter(|(_, done)| !**done) {
            if let Some(at) = unapplied.iter().position(|old| *old == link.target) {
                unapplied.swap_remove(at);
                left += 1;
            }
        }
        if !done.contains(&true) {
            return Ok((left, None));
        }
        let bytes = bytes_of(&text, marked);
        self.storage.write(path, &bytes).await?;
        let written = (content_hash(&bytes), note.into_owned());
        Ok((left, Some(written)))
    }

    /// Whether the note at `path` is its folder's folder note.
    fn is_folder_note(&self, path: &VaultPath) -> bool {
        path.parent()
            .and_then(|folder| self.folder_note(&folder))
            .is_some_and(|note| note == *path)
    }

    /// Moves the file or folder at `from` to `to` in storage and in the
    /// index.
    async fn move_entry(&mut self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        self.storage.rename(from, to).await?;
        let mut moved = Vec::new();
        for entry in self.index.inside(from) {
            let rest = &entry.as_str()[from.as_str().len()..];
            let moved_to = VaultPath::new(&format!("{to}{rest}"))?;
            self.index.rename(&entry, moved_to.clone());
            // A moved note's own relative dependencies are textually the same
            // but resolve elsewhere now, so re-resolve them from the new
            // location. Markdown notes have none (ADR-0031).
            if self.index.kind(&moved_to) == Some(NodeKind::Note) && !self.is_markdown(&moved_to) {
                moved.push(moved_to);
            }
        }
        for notes in moved.chunks(READS) {
            let read = join_all(notes.iter().map(|note| self.storage.read(note))).await;
            for (note, bytes) in notes.iter().zip(read) {
                if let Some(bytes) = bytes? {
                    let text = text_of(&bytes);
                    let dependencies = NoteIndex::read(note, &text, &self.types).dependencies;
                    self.index.set_dependencies(note, dependencies);
                }
            }
        }
        Ok(())
    }

    /// Moves the note, file or folder at `path` (with its contents) to the
    /// trash: the operating system's trash where the storage has one
    /// (desktop), else the vault's fallback trash, `.rocky/trash/`. Rocky
    /// never destroys files.
    pub async fn trash(&mut self, path: &VaultPath) -> Result<()> {
        if path.is_root() {
            return Err(Error::InvalidPath(path.to_string()));
        }
        if self.index.kind(path).is_none() {
            return Err(Error::NotFound(path.clone()));
        }
        self.storage.trash(path).await?;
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
                        for found in self.listing(&folder).await? {
                            if found.kind == NodeKind::Folder {
                                folders.push(found.path.clone());
                                self.index.insert_folder(found.path);
                            } else if let Some(bytes) = self.storage.read(&found.path).await? {
                                self.index_file(&found.path, &bytes);
                            }
                        }
                    }
                }
                Some(EntryKind::File) => {
                    if let Some(bytes) = self.storage.read(&original).await? {
                        self.index_file(&original, &bytes);
                    }
                }
                None => {}
            }
        }
        Ok(original)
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

    /// Every note with the names it can be found by, sorted by path: what
    /// quick open and link completion list. It reads no files.
    pub fn list_notes(&self) -> Vec<NoteSummary> {
        self.index
            .notes()
            .iter()
            .map(|(path, note)| NoteSummary {
                path: path.clone(),
                title: note.title.clone(),
                aliases: note.aliases.clone(),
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

    /// Removes the clone position of the note at `path` from under `parent`
    /// by editing only its `parents` property (issue #69). `parent` is the
    /// exact folder or note path carried by the tree node's `cloneParent`:
    /// every entry that names that place goes.
    /// The file stays at its home and no other property or clone changes.
    /// Fails with [`Error::NotFound`] when that position does not exist.
    pub async fn remove_clone(&mut self, path: &VaultPath, parent: &VaultPath) -> Result<()> {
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

    /// Searches every indexed note's content for `query`, case-insensitively
    /// (issue #71). Results are sorted by path and carry each matching line,
    /// with its one-based line number and original casing, as context. Other
    /// files are not searched. An empty or whitespace-only query matches
    /// nothing. It goes through the text the index keeps, and reads only the
    /// notes that did not fit in it ([`Vault::set_text_budget`]).
    pub async fn search(&self, query: &str) -> Result<Vec<SearchResult>> {
        let query = query.trim().to_lowercase();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let found = |path: &VaultPath, text: &str| {
            let matches = search_note(text, &query);
            (!matches.is_empty()).then(|| SearchResult {
                path: path.clone(),
                matches,
            })
        };
        let mut kept = Vec::new();
        let mut unkept = Vec::new();
        for (path, note) in self.index.notes() {
            match &note.text {
                Some(text) => kept.push((path, text)),
                None => unkept.push(path),
            }
        }
        let mut results: Vec<SearchResult> = spread(&kept, |(path, text)| found(path, text))
            .into_iter()
            .flatten()
            .collect();
        for paths in unkept.chunks(READS) {
            let texts = join_all(paths.iter().map(|path| self.storage.read(path))).await;
            for (path, bytes) in paths.iter().zip(texts) {
                // One deleted a moment ago has nothing to find.
                if let Some(bytes) = bytes? {
                    results.extend(found(path, &text_of(&bytes)));
                }
            }
        }
        // Files whose plugin offered their text (issue #94), among the notes.
        for (path, document_type) in self.index.file_types() {
            let Some(document_type) = document_type else {
                continue;
            };
            let Some(pages) = self
                .index
                .hash(path)
                .and_then(|hash| self.search_text.pages(document_type.as_str(), hash))
            else {
                continue;
            };
            let matches = search_pages(pages, &query);
            if !matches.is_empty() {
                results.push(SearchResult {
                    path: path.clone(),
                    matches,
                });
            }
        }
        results.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(results)
    }

    /// Keeps at most `bytes` of note text in memory for search, dropping what
    /// is kept now; the next sweep keeps what fits. A search
    /// reads the notes that do not fit from storage, which is much slower.
    pub fn set_text_budget(&mut self, bytes: usize) {
        self.index.set_text_budget(bytes);
    }

    /// The indexed files of `document_type` whose text a plugin has yet to
    /// extract for search, or whose file changed since (issue #94): what the
    /// plugin has to read next. Empty while the plugin never offers text.
    pub fn pending_text(&self, document_type: &str) -> Vec<VaultPath> {
        self.index
            .file_types()
            .iter()
            .filter(|(_, found)| found.as_ref().is_some_and(|t| t.as_str() == document_type))
            // Files are hashed once their type has any text, so one without a
            // hash has none.
            .filter(|(path, _)| {
                self.index
                    .hash(path)
                    .is_none_or(|hash| self.search_text.pages(document_type, hash).is_none())
            })
            .map(|(path, _)| path.clone())
            .collect()
    }

    /// What tells the content the file at `path` has now from any other, for
    /// [`Vault::set_text`]. `None` for a path that is not in the index or that
    /// storage no longer holds.
    pub async fn content_hash(&self, path: &VaultPath) -> Result<Option<String>> {
        let bytes = self.read_file(path).await?;
        Ok(bytes.map(|bytes| hash_key(content_hash(&bytes))))
    }

    /// Keeps `pages` — the text of the file at `path`, one entry per page — in
    /// the index, so search finds the file by it (issue #94). The text stays
    /// valid while the file's content does.
    ///
    /// `hash` is the file's [`Vault::content_hash`] from before it was read to
    /// extract the text, which can take a while. When the index knows the file
    /// with another content, or it has another by now, the text is dropped and
    /// the file stays among [`Vault::pending_text`]: the sweep that finds the
    /// change reports it. `NotFound` for a path that is not
    /// an indexed non-note file: notes are searched as they are, and a file
    /// without a document type has no plugin to extract from it.
    pub async fn set_text(
        &mut self,
        path: &VaultPath,
        pages: Vec<String>,
        hash: &str,
    ) -> Result<()> {
        let document_type = match (self.index.kind(path), self.index.file_types().get(path)) {
            (Some(NodeKind::File), Some(Some(document_type))) => document_type.clone(),
            _ => return Err(Error::NotFound(path.clone())),
        };
        let extracted_from = hash;
        let is_same = |hash: u64| hash_key(hash) == extracted_from;
        let hash = match self.index.hash(path) {
            Some(hash) if is_same(hash) => hash,
            Some(_) => return Ok(()),
            None => {
                let bytes = self
                    .storage
                    .read(path)
                    .await?
                    .ok_or_else(|| Error::NotFound(path.clone()))?;
                let hash = content_hash(&bytes);
                if !is_same(hash) {
                    return Ok(());
                }
                let content = Content {
                    hash: Some(hash),
                    ..self.index.content(path)
                };
                self.index.set_content(path.clone(), content);
                hash
            }
        };
        let document_type = document_type.as_str();
        self.unsaved_text += pages.iter().map(String::len).sum::<usize>();
        self.search_text.set(document_type, hash, pages);
        // The text is one file, so saving it for each of a thousand PDFs would
        // write it a thousand times over. It is saved each time it has grown
        // by a part, and with the last file; what a crash loses in between is
        // extracted again.
        if self.unsaved_text * 4 >= self.saved_text || self.pending_text(document_type).is_empty() {
            self.save_search_text().await?;
        }
        Ok(())
    }

    /// Drops everything extracted for `document_type`, as its plugin turns
    /// the text off (issue #94): nothing of it stays in the index or on disk.
    pub async fn clear_text(&mut self, document_type: &str) -> Result<()> {
        if self.search_text.clear(document_type) {
            self.save_search_text().await?;
        }
        Ok(())
    }

    /// Writes the extracted text, without the text of files that changed or
    /// are gone since.
    async fn save_search_text(&mut self) -> Result<()> {
        let live: BTreeSet<(String, String)> = self
            .index
            .file_types()
            .iter()
            .filter_map(|(path, document_type)| {
                let hash = self.index.hash(path)?;
                Some((document_type.as_ref()?.to_string(), hash_key(hash)))
            })
            .collect();
        self.search_text.retain(|document_type, hash| {
            live.contains(&(document_type.to_owned(), hash.to_owned()))
        });
        self.saved_text = self.search_text.save(&self.storage).await?;
        self.unsaved_text = 0;
        Ok(())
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
                note.links.iter().any(|link| {
                    matches!(
                        self.resolve_target(source, &link.target),
                        Resolution::Resolved(found) if found == *path
                    )
                })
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
    }

    /// `text`, which says `note`, after `rewrites`, which are ordered from the
    /// last to the first, and what it says then. `None` when some link would
    /// not read as it should.
    fn rewritten(
        &self,
        path: &VaultPath,
        text: &str,
        note: &NoteIndex,
        rewrites: &[&LinkRewrite],
        importers: &Importers,
    ) -> Option<(String, NoteIndex)> {
        let written = text;
        let mut text = text.to_owned();
        for rewrite in rewrites {
            let link = note.targets().find(|link| link.range == rewrite.range)?;
            let new = match link.syntax {
                LinkSyntax::Typst | LinkSyntax::TypstPath => escape_target(&rewrite.new_target),
                LinkSyntax::Markdown => percent_encode(&rewrite.new_target),
                LinkSyntax::Wikilink => rewrite.new_target.clone(),
                LinkSyntax::Html => {
                    let quote = written[..rewrite.range.start].chars().next_back();
                    let quote = quote.filter(|quote| matches!(quote, '"' | '\''));
                    address(&rewrite.new_target, &written[rewrite.range.clone()], quote)
                }
                LinkSyntax::Property(quote) => quote.escape(&rewrite.new_target),
                LinkSyntax::Parent(quote) => {
                    let target = &rewrite.new_target;
                    // It would end, or open, the Typst comment around it.
                    let breaks_comment = ["/*", "*/"].iter().any(|found| target.contains(found));
                    if breaks_comment && !self.is_markdown(path) {
                        return None;
                    }
                    // No target tells a folder from a note beside it with its
                    // name.
                    self.resolve_parent(path, target)?;
                    quote.escape_value(target)
                }
            };
            if link.syntax == LinkSyntax::TypstPath
                && let Some(name) = module_name_to_keep(
                    written,
                    &rewrite.range,
                    (&rewrite.old_target, &rewrite.new_target),
                    |name| self.shares_name(path, name, importers),
                )
            {
                // After the closing quote.
                text.insert_str(rewrite.range.end + 1, &format!(" as {name}"));
            }
            text.replace_range(rewrite.range.clone(), &new);
        }
        let after = NoteIndex::read(path, &text, &self.types);
        let as_expected = after.links.len() == note.links.len()
            && after.paths.len() == note.paths.len()
            && after.parents.len() == note.parents.len()
            && note.targets().zip(after.targets()).all(|(before, after)| {
                let rewrite = rewrites
                    .iter()
                    .find(|rewrite| rewrite.range == before.range);
                // A parent may get the quotes it needs now.
                let same_syntax =
                    after.syntax == before.syntax || matches!(before.syntax, LinkSyntax::Parent(_));
                same_syntax
                    && after.target
                        == *rewrite.map_or(&before.target, |rewrite| &rewrite.new_target)
            });
        as_expected.then_some((text, after))
    }

    /// The notes that import, include or embed each file, by the file's name:
    /// a move leaves some of their paths behind until they are rewritten.
    fn importers(&self) -> Importers {
        let mut importers = Importers::new();
        for (note, index) in self.index.notes() {
            for file in &index.dependencies {
                let notes = importers.entry(file.name().to_owned()).or_default();
                notes.push(note.clone());
            }
        }
        importers
    }

    /// Whether a note that imports the one at `path`, or imports one that
    /// does, has `name` in its text: what a note imports is also its own to
    /// give to others.
    fn shares_name(&self, path: &VaultPath, name: &str, importers: &Importers) -> bool {
        let mut seen = BTreeSet::from([path]);
        let mut queue = vec![path];
        while let Some(file) = queue.pop() {
            for note in importers.get(file.name()).into_iter().flatten() {
                if !seen.insert(note) {
                    continue;
                }
                let text = self.index.notes().get(note).map(|note| &note.text);
                // One whose text the index has no room for may well have it.
                if text.is_some_and(|text| text.as_ref().is_none_or(|text| text.contains(name))) {
                    return true;
                }
                queue.push(note);
            }
        }
        false
    }

    /// The folder note of `folder` (`X/X.typ` for folder `X`), when it has
    /// one.
    pub fn folder_note(&self, folder: &VaultPath) -> Option<VaultPath> {
        if self.index.kind(folder) != Some(NodeKind::Folder) {
            return None;
        }
        tree::folder_note_of(folder, &self.types, |note| {
            self.index.kind(note) == Some(NodeKind::Note)
        })
    }

    /// Whether the note at `path` is a Markdown note (ADR-0031).
    fn is_markdown(&self, path: &VaultPath) -> bool {
        self.types.document_type(path) == Some(&DocumentType::markdown())
    }

    /// The vault links in `text`, the note at `path`: Typst `#link` calls in a
    /// Typst note; Markdown links and wikilinks, those in properties too, in a
    /// Markdown note.
    fn links_in(&self, path: &VaultPath, text: &str) -> Vec<Link> {
        if self.is_markdown(path) {
            extract_markdown_links(text)
        } else {
            extract_links(text)
        }
    }

    /// Where the note at `path` keeps its properties: Markdown notes in
    /// frontmatter, every other note in a Typst comment header.
    fn header_format(&self, path: &VaultPath) -> HeaderFormat {
        match self.types.document_type(path) {
            Some(document_type) if *document_type == DocumentType::markdown() => {
                HeaderFormat::Markdown
            }
            _ => HeaderFormat::Typst,
        }
    }

    /// The resolved clone edges in the current index: each extra parent to
    /// the notes that declared it. A note's physical parent is not an extra
    /// position, nor is the note itself. Missing and ambiguous targets add
    /// no edge; cycles are cut when the tree is walked.
    fn clone_edges(&self) -> BTreeMap<VaultPath, Vec<VaultPath>> {
        let mut edges: BTreeMap<VaultPath, Vec<VaultPath>> = BTreeMap::new();
        for (note, index) in self.index.notes() {
            for link in &index.parents {
                let Some(parent) = self.resolve_parent(note, &link.target) else {
                    continue;
                };
                if parent == *note || note.parent().as_ref() == Some(&parent) {
                    continue;
                }
                edges.entry(parent).or_default().push(note.clone());
            }
        }
        for notes in edges.values_mut() {
            notes.sort();
            notes.dedup();
        }
        edges
    }

    /// The place in the tree that `path`, a folder or note, is: a folder with
    /// a folder note is one place with it (ADR-0022), named by the note.
    fn place(&self, path: VaultPath) -> VaultPath {
        self.folder_note(&path).unwrap_or(path)
    }

    /// Resolves one `parents` target to a folder or note, by the
    /// [`place`](Self::place) it is. Targets use the
    /// same rooted, relative, name and unique-suffix forms as note links;
    /// `/` names the vault root. Files and ambiguous targets are not parents.
    /// The path a note had before it became a folder note (`/X.typ` for
    /// `X/X.typ`) still names it, as its path without the extension does.
    fn resolve_parent(&self, from: &VaultPath, target: &str) -> Option<VaultPath> {
        self.find_parent(from, target).or_else(|| {
            let stem = self.types.note_stem(target)?;
            self.find_parent(from, &format!("{stem}/{}", last_segment(target)))
        })
    }

    /// [`resolve_parent`](Self::resolve_parent) with `target` as it is.
    fn find_parent(&self, from: &VaultPath, target: &str) -> Option<VaultPath> {
        if target.is_empty() {
            return None;
        }
        if target.starts_with("./") || target.starts_with("../") {
            let folder = from.parent().unwrap_or(VaultPath::ROOT);
            return join_relative(&folder, target).and_then(|path| self.exact_parent(&path));
        }
        if target.starts_with('/') {
            return VaultPath::new(target)
                .ok()
                .and_then(|path| self.exact_parent(&path));
        }

        let mut candidates = match self.by_name_or_path(target) {
            Resolution::Resolved(path) if self.index.kind(&path) == Some(NodeKind::Note) => {
                vec![path]
            }
            Resolution::Ambiguous(paths) => paths
                .into_iter()
                .filter(|path| self.index.kind(path) == Some(NodeKind::Note))
                .collect(),
            _ => Vec::new(),
        };
        let folders: Vec<VaultPath> = self
            .index
            .named(last_segment(target), &self.types)
            .iter()
            .filter(|path| {
                self.index.kind(path) == Some(NodeKind::Folder) && ends_with(path.as_str(), target)
            })
            .cloned()
            .collect();
        // A folder with this very name wins over a note with it in another
        // case, or as an alias.
        if !folders.is_empty() {
            candidates.retain(|note| {
                let stem = self.types.note_stem(note.as_str());
                ends_with(note.as_str(), target) || stem.is_some_and(|s| ends_with(s, target))
            });
        }
        candidates.extend(folders.into_iter().map(|folder| self.place(folder)));
        candidates.sort();
        candidates.dedup();
        (candidates.len() == 1).then(|| candidates.remove(0))
    }

    /// What `link`, in the note at `from`, points at, when it is one thing.
    fn follow(&self, from: &VaultPath, link: &Link) -> Option<VaultPath> {
        if matches!(link.syntax, LinkSyntax::Parent(_)) {
            return self.resolve_parent(from, &link.target);
        }
        match self.resolve_target(from, &link.target) {
            Resolution::Resolved(path) => Some(path),
            _ => None,
        }
    }

    /// The `parents` target for the folder or note at `path`, written in the
    /// note at `from`, in the workspace setting's style.
    fn parent_target(&self, from: &VaultPath, path: &VaultPath) -> String {
        let from_root = format!("/{path}");
        let candidates = match self.settings.link_target {
            LinkTargetStyle::Shortest => {
                let segments: Vec<&str> = path.segments().collect();
                (0..segments.len())
                    .rev()
                    .flat_map(|start| {
                        let suffix = segments[start..].join("/");
                        let stem = self.types.note_stem(&suffix).map(str::to_owned);
                        stem.into_iter().chain([suffix])
                    })
                    .collect()
            }
            LinkTargetStyle::VaultRoot => Vec::new(),
            LinkTargetStyle::Relative => vec![relative_target(from, path)],
        };
        candidates
            .into_iter()
            .find(|target| self.resolve_parent(from, target).as_ref() == Some(path))
            .unwrap_or(from_root)
    }

    /// The folder or note at an explicit `path`, accepting a note without
    /// its `.typ` suffix. A folder and a note beside it with the same stem
    /// are ambiguous, as they are elsewhere in link resolution.
    fn exact_parent(&self, path: &VaultPath) -> Option<VaultPath> {
        if path.is_root() {
            return Some(VaultPath::ROOT);
        }
        let mut candidates = match self.index.kind(path) {
            Some(NodeKind::Folder | NodeKind::Note) => vec![self.place(path.clone())],
            _ => Vec::new(),
        };
        if !self.types.is_note(path) {
            for extension in self.types.note_extensions() {
                if let Ok(note) = VaultPath::new(&format!("{path}{extension}"))
                    && self.index.kind(&note) == Some(NodeKind::Note)
                    && !candidates.contains(&note)
                {
                    candidates.push(note);
                }
            }
        }
        (candidates.len() == 1).then(|| candidates.remove(0))
    }

    /// What the link `target`, written in the note at `from`, points at
    /// (ADR-0021, ADR-0030). The target is the destination string, in one of
    /// four forms:
    ///
    /// - a bare note name (`Ideas`), matching note names and the names of
    ///   other files (`report.pdf`), and an alias when nothing has the name;
    /// - the shortest unique path (`Work/Ideas`), matching the end of a
    ///   path at a folder boundary, with or without `.typ`;
    /// - a vault-root path (`/Work/Ideas.typ`);
    /// - a path relative to `from`'s folder (`../Work/Ideas.typ`).
    ///
    /// A target that matches several notes or files is ambiguous, never
    /// resolved silently. A name in another case matches when none has the
    /// case written. An optional `#heading` follows the target; a heading
    /// alone (`#intro`) points into `from` itself. In a Typst note the
    /// fragment matches a heading's label first and its text second (issue
    /// #63), both exactly; see [`match_markdown_heading`] for a Markdown note.
    /// The [`ResolvedLink`] carries the heading it matched, or none when the
    /// fragment matches nothing.
    pub fn resolve_link(&self, from: &VaultPath, target: &str) -> ResolvedLink {
        let resolution = self.resolve_target(from, target);
        let heading = Target::parse(target)
            .heading
            .and_then(|fragment| match &resolution {
                Resolution::Resolved(note) => {
                    let headings: &[Heading] = self
                        .index
                        .notes()
                        .get(note)
                        .map_or(&[], |note| &note.headings);
                    if self.is_markdown(note) {
                        match_markdown_heading(headings, fragment).cloned()
                    } else {
                        match_heading(headings, fragment).cloned()
                    }
                }
                _ => None,
            });
        ResolvedLink {
            resolution,
            heading,
        }
    }

    /// What [`resolve_link`](Self::resolve_link) finds, without looking for
    /// the heading.
    fn resolve_target(&self, from: &VaultPath, target: &str) -> Resolution {
        let Target { path, heading } = Target::parse(target);
        if path.is_empty() {
            match heading {
                Some(_) => Resolution::Resolved(from.clone()),
                None => Resolution::Missing,
            }
        } else if path.starts_with("./") || path.starts_with("../") {
            let folder = from.parent().unwrap_or(VaultPath::ROOT);
            join_relative(&folder, path).map_or(Resolution::Missing, |path| self.at_path(&path))
        } else if path.starts_with('/') {
            VaultPath::new(path).map_or(Resolution::Missing, |path| self.at_path(&path))
        } else {
            self.by_name_or_path(path)
        }
    }

    /// The note or file at `path`, with or without its note extension; in
    /// another case when there is none in the case written.
    fn at_path(&self, path: &VaultPath) -> Resolution {
        match self.exact(path) {
            Resolution::Missing => {
                let path = path.as_str().to_lowercase();
                resolution(self.files_named(&path, |entry| entry.to_lowercase() == path))
            }
            found => found,
        }
    }

    /// The note or file at `path`, or notes at `path` plus a registered
    /// note extension.
    fn exact(&self, path: &VaultPath) -> Resolution {
        let is_file = matches!(self.index.kind(path), Some(NodeKind::Note | NodeKind::File));
        if is_file {
            return Resolution::Resolved(path.clone());
        }
        if path.is_root() || self.types.document_type(path).is_some() {
            return Resolution::Missing;
        }
        let mut candidates: Vec<VaultPath> = self
            .types
            .note_extensions()
            .filter_map(|extension| VaultPath::new(&format!("{path}{extension}")).ok())
            .filter(|note| self.index.kind(note) == Some(NodeKind::Note))
            .collect();
        candidates.dedup();
        resolution(candidates)
    }

    /// The notes and files whose path ends with `path` (with or without its
    /// note extension) at a folder boundary. A name in the case written wins
    /// over one in another case, and any name over an alias: the notes with a
    /// bare name as an alias are looked at last.
    fn by_name_or_path(&self, path: &str) -> Resolution {
        let named = self.files_named(path, |entry| ends_with(entry, path));
        if !named.is_empty() {
            return resolution(named);
        }
        let folded = path.to_lowercase();
        let named = self.files_named(path, |entry| ends_with(&entry.to_lowercase(), &folded));
        if !named.is_empty() || path.contains('/') {
            return resolution(named);
        }
        let aliased = self.index.with_alias(path, &self.types);
        let exact: Vec<VaultPath> = aliased
            .iter()
            .filter(|note| {
                let note = self.index.notes().get(note);
                note.is_some_and(|note| note.aliases.iter().any(|alias| alias == path))
            })
            .cloned()
            .collect();
        resolution(if exact.is_empty() {
            aliased.to_vec()
        } else {
            exact
        })
    }

    /// The notes and files with the name `path` ends in, in any case, whose
    /// path `matches`, with or without its note extension.
    fn files_named(&self, path: &str, matches: impl Fn(&str) -> bool) -> Vec<VaultPath> {
        self.index
            .named(last_segment(path), &self.types)
            .iter()
            .filter(|entry| match self.index.kind(entry) {
                None | Some(NodeKind::Folder) => false,
                Some(NodeKind::Note) => {
                    self.types.note_stem(entry.as_str()).is_some_and(&matches)
                        || matches(entry.as_str())
                }
                Some(NodeKind::File) => matches(entry.as_str()),
            })
            .cloned()
            .collect()
    }

    /// The target a new link to `path`, written in the note at `from`, should
    /// carry, in the workspace setting's style (ADR-0021): the shortest
    /// target (the bare note name when it is unique, else the shortest
    /// unique path), a vault-root path (`/Work/Ideas.typ`) or a path
    /// relative to `from` (`../Work/Ideas.typ`). An optional `#heading`
    /// follows the target; this is the target without one.
    pub fn link_target(&self, from: &VaultPath, path: &VaultPath) -> String {
        self.link_target_as(from, path, self.link_syntax(from))
    }

    /// The syntax a new link written in the note at `from` takes: Typst's
    /// `#link` in a Typst note, and in a Markdown note the workspace's choice
    /// of wikilink or Markdown link (ADR-0031).
    pub fn link_syntax(&self, from: &VaultPath) -> LinkSyntax {
        if !self.is_markdown(from) {
            return LinkSyntax::Typst;
        }
        match self.settings.markdown_links {
            MarkdownLinks::Wikilink => LinkSyntax::Wikilink,
            MarkdownLinks::Markdown => LinkSyntax::Markdown,
        }
    }

    /// [`link_target`](Self::link_target) for a link written in `syntax`.
    /// A Markdown link names the target's own extension (`Ideas.md`,
    /// `Paper.typ`); a wikilink leaves out `.md` and keeps any other.
    fn link_target_as(&self, from: &VaultPath, path: &VaultPath, syntax: LinkSyntax) -> String {
        let target = match self.settings.link_target {
            // A page finds a file by its path alone.
            _ if syntax == LinkSyntax::Html => relative_target(from, path),
            LinkTargetStyle::Shortest => self.shortest_target(path, syntax),
            LinkTargetStyle::VaultRoot => format!("/{}", path),
            LinkTargetStyle::Relative => relative_target(from, path),
        };
        match syntax {
            LinkSyntax::Wikilink | LinkSyntax::Property(_) => self.without_md(from, path, target),
            LinkSyntax::Typst
            | LinkSyntax::TypstPath
            | LinkSyntax::Markdown
            | LinkSyntax::Html
            | LinkSyntax::Parent(_) => target,
        }
    }

    /// `target` without a trailing `.md`, when what is left still resolves
    /// to `path` from `from`: a wikilink leaves the extension out (ADR-0031).
    fn without_md(&self, from: &VaultPath, path: &VaultPath, target: String) -> String {
        match target.strip_suffix(".md") {
            Some(bare)
                if self.is_markdown(path)
                    && matches!(
                        self.resolve_target(from, bare),
                        Resolution::Resolved(found) if found == *path
                    ) =>
            {
                bare.to_owned()
            }
            _ => target,
        }
    }

    /// The shortest target for `path`: its name or, when others share it, the
    /// shortest end of its path that resolves to exactly this file. A note's suffix drops its document
    /// type's extension (`Work/Ideas`, not `Work/Ideas.typ`), except in a
    /// Markdown link or a wikilink to a note that is not Markdown, which keep
    /// it (ADR-0031).
    fn shortest_target(&self, path: &VaultPath, syntax: LinkSyntax) -> String {
        let depth = path.segments().count();
        for start in (0..depth).rev() {
            if let Some(target) = self.target_from(path, start, syntax) {
                return target;
            }
        }
        // Another path ends with this whole one, as `Work/Ideas.typ` does
        // with `Ideas.typ`: only the path from the vault root is its own.
        format!("/{path}")
    }

    /// The end of `path` from its segment `start` on, as `syntax` writes it,
    /// when it resolves to exactly this file.
    fn target_from(&self, path: &VaultPath, start: usize, syntax: LinkSyntax) -> Option<String> {
        let keeps_extension = match syntax {
            LinkSyntax::Typst | LinkSyntax::TypstPath | LinkSyntax::Parent(_) => false,
            LinkSyntax::Markdown | LinkSyntax::Html => true,
            LinkSyntax::Wikilink | LinkSyntax::Property(_) => !self.is_markdown(path),
        };
        let segments: Vec<&str> = path.segments().collect();
        let suffix = segments[start..].join("/");
        let bare = self.types.note_stem(&suffix).unwrap_or(suffix.as_str());
        // The bare name first (a note's shortest form), then the suffix as it
        // is on disk (a file's name).
        let candidates: &[&str] = if keeps_extension {
            &[suffix.as_str()]
        } else {
            &[bare, suffix.as_str()]
        };
        candidates
            .iter()
            .find(|candidate| {
                // `Note: a` alone would be a link out of the vault.
                !has_url_scheme(candidate)
                    && matches!(
                        self.by_name_or_path(candidate),
                        Resolution::Resolved(found) if found == *path
                    )
            })
            .map(|candidate| (*candidate).to_owned())
    }
}

/// See [`Vault::importers`].
type Importers = HashMap<String, Vec<VaultPath>>;

/// What a link that matches `candidates` resolves to.
fn resolution(mut candidates: Vec<VaultPath>) -> Resolution {
    candidates.sort();
    candidates.dedup();
    match candidates.len() {
        0 => Resolution::Missing,
        1 => Resolution::Resolved(candidates.remove(0)),
        _ => Resolution::Ambiguous(candidates),
    }
}

/// Whether the path `entry` is `tail` or ends with it at a folder boundary.
fn ends_with(entry: &str, tail: &str) -> bool {
    entry
        .strip_suffix(tail)
        .is_some_and(|head| head.is_empty() || head.ends_with('/'))
}

fn last_segment(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or_default()
}

/// A note as it is in storage.
struct StoredNote {
    /// Without a byte order mark, which the file has when it is `marked`.
    text: String,
    marked: bool,
    /// The hash of the file's bytes.
    hash: u64,
}

/// One file or folder a sweep found in storage.
struct Found {
    path: VaultPath,
    kind: NodeKind,
    document_type: Option<DocumentType>,
    version: Option<FileVersion>,
}

/// What a sweep learned about a file or folder the index is behind on.
struct Update {
    file: Found,
    /// The hash of the file's bytes, when they were read.
    hash: Option<u64>,
    note: Option<NoteIndex>,
}

/// A sweep under way: what is left to look at, and what it learned so far.
struct Sweep {
    /// Folders still to list.
    folders: Vec<VaultPath>,
    /// Everything storage holds that belongs in the index.
    seen: BTreeSet<VaultPath>,
    /// What the index is behind on, still to be read.
    behind: Vec<Found>,
    updates: Vec<Update>,
    /// The size of the note text in `updates`, and of what it replaces.
    text_size: usize,
    replaced_size: usize,
}

impl Default for Sweep {
    fn default() -> Self {
        Self {
            folders: vec![VaultPath::ROOT],
            seen: BTreeSet::new(),
            behind: Vec::new(),
            updates: Vec::new(),
            text_size: 0,
            replaced_size: 0,
        }
    }
}

/// What [`Vault::sweep_step`] came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SweepStep {
    /// There is more of this sweep to do.
    More,
    /// The index is up to date; what changed outside Rocky, if anything.
    Done(Option<IndexDelta>),
}

/// What reading a file a sweep found came to.
enum Read {
    Bytes(Vec<u8>),
    /// The index can do without its bytes.
    NotNeeded,
    /// Deleted since it was listed.
    Gone,
}

/// Folders asked of storage in one step of a sweep, for the same reason as
/// [`READS`]. Fewer, as each can hold many files.
const LISTS: usize = 16;

/// Files asked of storage at once. A browser answers many reads together far
/// sooner than one after the other; a folder on the device takes them in turn.
pub(crate) const READS: usize = 64;

/// [`READS`] while a vault is read for the first time.
const FIRST_READS: usize = 256;

/// Files whose bytes are in memory at once while the index is built.
const BATCH: usize = 1024;

/// Reads what the index keeps from each file's bytes.
fn read_files(files: Vec<(Found, Option<Vec<u8>>)>, types: &DocumentTypes) -> Vec<Update> {
    // Parsing is most of the work of opening a vault.
    let read = spread(&files, |(file, bytes)| {
        let hash = bytes.as_deref().map(content_hash);
        let note = bytes
            .as_deref()
            .filter(|_| file.kind == NodeKind::Note)
            .map(|bytes| NoteIndex::read(&file.path, &text_of(bytes), types));
        (hash, note)
    });
    files
        .into_iter()
        .zip(read)
        .map(|((file, _), (hash, note))| Update { file, hash, note })
        .collect()
}

/// `call` on every one of `items`, in order. Each note stands alone, so the
/// work is spread over the cores where there are threads (ADR-0016).
fn spread<T: Sync, R: Send>(items: &[T], call: impl Fn(&T) -> R + Sync) -> Vec<R> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        /// Files that are worth a thread.
        const SHARE: usize = 32;
        let threads = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(items.len() / SHARE);
        if threads > 1 {
            let share = items.len().div_ceil(threads);
            let call = &call;
            return std::thread::scope(|scope| {
                let workers: Vec<_> = items
                    .chunks(share)
                    .map(|items| scope.spawn(move || items.iter().map(call).collect::<Vec<_>>()))
                    .collect();
                workers
                    .into_iter()
                    .flat_map(|worker| match worker.join() {
                        Ok(results) => results,
                        Err(panic) => std::panic::resume_unwind(panic),
                    })
                    .collect()
            });
        }
    }
    items.iter().map(call).collect()
}

/// How long the watcher waits after a sweep that took `sweep`: a second, or
/// longer when sweeps are slow, so that watching a huge vault or a slow disk
/// never keeps the vault busy. Within a sweep, calls go between its steps
/// ([`Vault::sweep_step`]).
pub fn sweep_pause(sweep: Duration) -> Duration {
    (sweep * 10).clamp(Duration::from_secs(1), Duration::from_secs(30))
}

/// Whether the vault's settings turn the Markdown plugin on (ADR-0031).
fn markdown_enabled(settings: &Settings) -> bool {
    settings.enabled_plugins.iter().any(|id| id == "markdown")
}

/// Registers the note types of the plugins the settings turn on: Markdown
/// notes are notes only while their plugin is on (ADR-0029, ADR-0031).
fn apply_plugin_types(types: &mut DocumentTypes, settings: &Settings) {
    // The default note type is the first one and is never unregistered:
    // Markdown gives the place back to Typst before it can leave, and the
    // vault's own choice is applied last.
    if *types.default_note_type() == DocumentType::markdown() {
        types.set_default_note_type(&DocumentType::typst());
    }
    if markdown_enabled(settings) {
        types.register_note_type(DocumentType::markdown(), ".md");
    } else {
        types.unregister_note_type(&DocumentType::markdown());
    }
    if settings.default_note_type != DocumentType::typst() {
        types.set_default_note_type(&settings.default_note_type);
    }
}

/// `path` as it is after `moves`: a path equal to a move's `from`, or inside
/// it, gets that prefix replaced by `to`, the moves applied in order
/// (issue #67).
fn map_through_moves(moves: &[(VaultPath, VaultPath)], path: &VaultPath) -> VaultPath {
    let mut mapped = path.clone();
    for (from, to) in moves {
        if mapped == *from || mapped.starts_with(from) {
            let rest = &mapped.as_str()[from.as_str().len()..];
            if let Ok(moved) = VaultPath::new(&format!("{to}{rest}")) {
                mapped = moved;
            }
        }
    }
    mapped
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
