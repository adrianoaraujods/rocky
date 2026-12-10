use std::collections::BTreeMap;

use crate::headings::{Heading, extract_headings, match_heading};
use crate::ignore::IgnoreRules;
use crate::links::{Link, Resolution, ResolvedLink, Target, extract_links, join_relative};
use crate::settings::{LinkTargetStyle, settings_path};
use crate::trash::{self, TrashEntry};
use crate::tree::{self, NodeKind, TreeNode, name_key, note_name_key};
use crate::{
    EntryKind, Error, NameCollisions, NameProblem, NoteHeader, Properties, Result, Settings,
    Storage, VaultPath,
};

/// A note created under a parent by [`Vault::create_child_note`].
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ChildNote {
    /// The new note.
    pub path: VaultPath,
    /// Where the parent is now: it moves to `X/X.typ` when it was a plain
    /// note `X.typ`.
    pub parent: VaultPath,
}

/// An open vault: its storage backend plus the vault index built from it.
///
/// The index lives in memory and is rebuilt on [`Vault::open`] and by
/// [`Vault::rescan`]; the files in storage stay the source of truth.
pub struct Vault<S> {
    storage: S,
    settings: Settings,
    ignore: IgnoreRules,
    /// Every indexed folder, note and file (not the root).
    entries: BTreeMap<VaultPath, NodeKind>,
    /// Each note's aliases (from its `aliases` property), which links
    /// resolve to as well as its note name. Notes without any are left out.
    aliases: BTreeMap<VaultPath, Vec<String>>,
    /// Each note's headings, so a link's `#heading` fragment can be matched
    /// against them: label first, then text (issue #63). Notes without any
    /// are left out.
    headings: BTreeMap<VaultPath, Vec<Heading>>,
    /// Each note's content hash, so [`Vault::rescan`] tells an external edit
    /// from no change even when the note's size does not change.
    fingerprints: BTreeMap<VaultPath, u64>,
}

impl<S: Storage> Vault<S> {
    /// Opens the vault kept in `storage` and builds its index. `.rocky/` and
    /// `.git/` are never indexed, nor is anything matching an ignore pattern
    /// from the workspace settings (`.rocky/settings.json`).
    pub async fn open(storage: S) -> Result<Self> {
        let settings = match storage.read(&settings_path()?).await? {
            Some(bytes) => Settings::from_json(&bytes),
            None => Settings::default(),
        };
        let mut vault = Self {
            storage,
            ignore: IgnoreRules::new(&settings.ignore),
            settings,
            entries: BTreeMap::new(),
            aliases: BTreeMap::new(),
            headings: BTreeMap::new(),
            fingerprints: BTreeMap::new(),
        };
        vault.scan(VaultPath::ROOT).await?;
        Ok(vault)
    }

    /// The workspace settings, as read from `.rocky/settings.json`.
    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Saves `settings` as the workspace settings in `.rocky/settings.json`
    /// and applies them: changed ignore patterns rebuild the index.
    pub async fn write_settings(&mut self, settings: Settings) -> Result<()> {
        self.storage
            .write(&settings_path()?, &settings.to_json())
            .await?;
        let rescan = settings.ignore != self.settings.ignore;
        self.settings = settings;
        if rescan {
            self.ignore = IgnoreRules::new(&self.settings.ignore);
            self.entries.clear();
            self.fingerprints.clear();
            self.scan(VaultPath::ROOT).await?;
        }
        Ok(())
    }

    /// Reconciles the index with storage — the watcher's sweep (the
    /// snapshot-and-diff reconciler of ADR-0004): it reads storage afresh, so
    /// a missing or stale index is rebuilt here, and reports what changed
    /// since the index was last in step as an [`IndexDelta`]: paths, never
    /// file bytes. `None` when nothing changed.
    pub async fn rescan(&mut self) -> Result<Option<IndexDelta>> {
        let entries = std::mem::take(&mut self.entries);
        let fingerprints = std::mem::take(&mut self.fingerprints);
        self.aliases.clear();
        self.headings.clear();
        self.scan(VaultPath::ROOT).await?;
        let mut added = Vec::new();
        let mut changed = Vec::new();
        for (entry, kind) in &self.entries {
            match entries.get(entry) {
                None => added.push(entry.clone()),
                Some(old_kind) if old_kind != kind => changed.push(entry.clone()),
                Some(_) if self.fingerprints.get(entry) != fingerprints.get(entry) => {
                    changed.push(entry.clone())
                }
                Some(_) => {}
            }
        }
        let mut removed: Vec<_> = entries
            .keys()
            .filter(|entry| !self.entries.contains_key(entry))
            .cloned()
            .collect();
        added.sort();
        changed.sort();
        removed.sort();
        let delta = IndexDelta {
            added,
            removed,
            changed,
        };
        Ok((!delta.is_empty()).then_some(delta))
    }

    /// Indexes everything inside `folder`.
    async fn scan(&mut self, folder: VaultPath) -> Result<()> {
        let mut folders = vec![folder];
        while let Some(folder) = folders.pop() {
            for entry in self.storage.list(&folder).await? {
                let path = folder.join(&entry.name)?;
                if self.ignore.is_ignored(&path) {
                    continue;
                }
                let kind = match entry.kind {
                    EntryKind::Folder => {
                        folders.push(path.clone());
                        NodeKind::Folder
                    }
                    EntryKind::File if path.is_note() => NodeKind::Note,
                    EntryKind::File => NodeKind::File,
                };
                if kind == NodeKind::Note
                    && let Some(bytes) = self.storage.read(&path).await?
                {
                    self.index_aliases(&path, &String::from_utf8_lossy(&bytes));
                    self.index_headings(&path, &String::from_utf8_lossy(&bytes));
                    self.fingerprints.insert(path.clone(), content_hash(&bytes));
                }
                self.entries.insert(path, kind);
            }
        }
        Ok(())
    }

    /// The vault's folder tree, rooted at the vault root.
    pub fn tree(&self) -> TreeNode {
        tree::build(&self.entries)
    }

    /// The text of the note at `path`.
    pub async fn read_note(&self, path: &VaultPath) -> Result<String> {
        match self.entries.get(path) {
            Some(NodeKind::Note) => {}
            Some(_) => return Err(Error::NotANote(path.clone())),
            None => return Err(Error::NotFound(path.clone())),
        }
        let bytes = self
            .storage
            .read(path)
            .await?
            .ok_or_else(|| Error::NotFound(path.clone()))?;
        String::from_utf8(bytes)
            .map_err(|_| Error::Storage(format!("\"{path}\" is not UTF-8 text")))
    }

    /// Creates an empty note named `name` (a note name, without `.typ`) in
    /// `folder`, and returns its path.
    pub async fn create_note(&mut self, folder: &VaultPath, name: &str) -> Result<VaultPath> {
        let path = self.new_child(folder, name, ".typ").await?;
        self.check_unique(name, None)?;
        self.storage.write(&path, b"").await?;
        self.entries.insert(path.clone(), NodeKind::Note);
        self.fingerprints.insert(path.clone(), content_hash(&[]));
        Ok(path)
    }

    /// Creates an empty note named `name` as a child of `parent`, which may
    /// be a folder or any note (ADR-0025). A plain note `X.typ` is turned
    /// into the folder note `X/X.typ` first, so the child is created in
    /// `X/`; a folder note's children go in its folder. Nothing moves when
    /// the child can't be created.
    pub async fn create_child_note(&mut self, parent: &VaultPath, name: &str) -> Result<ChildNote> {
        let folder = match self.entries.get(parent) {
            Some(NodeKind::Folder) => parent.clone(),
            Some(NodeKind::Note) if self.is_folder_note(parent) => {
                parent.parent().unwrap_or(VaultPath::ROOT)
            }
            Some(NodeKind::Note) => {
                let stem = parent.name().strip_suffix(".typ").unwrap_or(parent.name());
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
        let path = folder.join(&format!("{name}.typ"))?;
        for taken in [&moved, &path] {
            if self.storage.stat(taken).await?.is_some() {
                return Err(Error::AlreadyExists(taken.clone()));
            }
        }
        if path == moved {
            return Err(Error::AlreadyExists(path));
        }
        match self.storage.stat(&folder).await? {
            None => {
                self.storage.create_folder(&folder).await?;
                self.entries.insert(folder.clone(), NodeKind::Folder);
            }
            Some(stat) if stat.kind == EntryKind::Folder && self.is_folder(&folder) => {}
            Some(_) => return Err(Error::AlreadyExists(folder)),
        }
        self.move_entry(parent, &moved).await?;
        let path = self.create_note(&folder, name).await?;
        Ok(ChildNote {
            path,
            parent: moved,
        })
    }

    /// Creates an empty folder named `name` in `folder`, and returns its
    /// path.
    pub async fn create_folder(&mut self, folder: &VaultPath, name: &str) -> Result<VaultPath> {
        let path = self.new_child(folder, name, "").await?;
        self.storage.create_folder(&path).await?;
        self.entries.insert(path.clone(), NodeKind::Folder);
        Ok(path)
    }

    /// Renames the note or folder at `path` to `name`, and returns its new
    /// path. A note's name is its filename without `.typ`, so renaming a
    /// note renames its file. A folder and its folder note (ADR-0022) are
    /// renamed together, whichever of the two is renamed. Other files are
    /// not renamed here.
    pub async fn rename(&mut self, path: &VaultPath, name: &str) -> Result<VaultPath> {
        let kind = match self.entries.get(path) {
            Some(NodeKind::File) => return Err(Error::NotANote(path.clone())),
            Some(kind) => *kind,
            None => return Err(Error::NotFound(path.clone())),
        };
        check_name(name)?;
        let folder = match kind {
            NodeKind::Folder => Some(path.clone()),
            _ if self.is_folder_note(path) => path.parent(),
            _ => None,
        };
        let Some(folder) = folder else {
            if path.name() == format!("{name}.typ") {
                return Ok(path.clone());
            }
            let parent = path.parent().unwrap_or(VaultPath::ROOT);
            let target = self.new_child(&parent, name, ".typ").await?;
            self.check_unique(name, Some(path))?;
            self.move_entry(path, &target).await?;
            return Ok(target);
        };
        if folder.name() == name {
            return Ok(path.clone());
        }
        let note = self.folder_note(&folder);
        let parent = folder.parent().unwrap_or(VaultPath::ROOT);
        let target = self.new_child(&parent, name, "").await?;
        if let Some(note) = &note {
            self.check_unique(name, Some(note))?;
        }
        let renamed_note = format!("{name}.typ");
        if note.is_some() {
            // The note's new name must be free inside the folder too.
            let inside = folder.join(&renamed_note)?;
            if self.storage.stat(&inside).await?.is_some() {
                return Err(Error::AlreadyExists(inside));
            }
        }
        self.move_entry(&folder, &target).await?;
        let Some(note) = note else {
            return Ok(target);
        };
        let moved = target.join(note.name())?;
        let note_target = target.join(&renamed_note)?;
        self.move_entry(&moved, &note_target).await?;
        Ok(if kind == NodeKind::Folder {
            target
        } else {
            note_target
        })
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
        if path.is_root() {
            return Err(Error::InvalidPath(path.to_string()));
        }
        let kind = match self.entries.get(path) {
            Some(kind) => *kind,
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
            return Ok(path.clone());
        }
        if self.storage.stat(&target).await?.is_some() {
            return Err(Error::AlreadyExists(target));
        }
        self.move_entry(&moved, &target).await?;
        Ok(match (pair, kind) {
            (true, NodeKind::Note) => target.join(&format!("{}.typ", moved.name()))?,
            _ => target,
        })
    }

    /// The folder note of `folder` (`X/X.typ` for folder `X`), when it has
    /// one.
    pub fn folder_note(&self, folder: &VaultPath) -> Option<VaultPath> {
        if self.entries.get(folder) != Some(&NodeKind::Folder) {
            return None;
        }
        tree::folder_note_of(folder).filter(|note| self.entries.get(note) == Some(&NodeKind::Note))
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
        let moved: Vec<_> = self
            .entries
            .range(from.clone()..)
            .take_while(|(entry, _)| entry.as_str().starts_with(from.as_str()))
            .filter(|(entry, _)| entry.starts_with(from))
            .map(|(entry, kind)| (entry.clone(), *kind))
            .collect();
        for (entry, kind) in moved {
            self.entries.remove(&entry);
            let rest = &entry.as_str()[from.as_str().len()..];
            let moved_to = VaultPath::new(&format!("{to}{rest}"))?;
            if let Some(aliases) = self.aliases.remove(&entry) {
                self.aliases.insert(moved_to.clone(), aliases);
            }
            if let Some(headings) = self.headings.remove(&entry) {
                self.headings.insert(moved_to.clone(), headings);
            }
            if let Some(fingerprint) = self.fingerprints.remove(&entry) {
                self.fingerprints.insert(moved_to.clone(), fingerprint);
            }
            self.entries.insert(moved_to, kind);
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
        if !self.entries.contains_key(path) {
            return Err(Error::NotFound(path.clone()));
        }
        self.storage.trash(path).await?;
        self.unindex(path);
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
        trash::list(&self.storage).await
    }

    /// Moves the fallback-trash entry at `path` (a [`TrashEntry::path`])
    /// back to where it was deleted from, recreating the folders it was in,
    /// and returns that path. Fails with [`Error::AlreadyExists`], leaving
    /// it in the trash, when something is at that path now.
    pub async fn restore(&mut self, path: &VaultPath) -> Result<VaultPath> {
        let original = trash::restore(&self.storage, path).await?;
        if !self.ignore.is_ignored(&original) {
            let mut parent = original.parent();
            while let Some(folder) = parent.filter(|folder| !folder.is_root()) {
                parent = folder.parent();
                self.entries.insert(folder, NodeKind::Folder);
            }
            match self.storage.stat(&original).await?.map(|stat| stat.kind) {
                Some(EntryKind::Folder) => {
                    self.entries.insert(original.clone(), NodeKind::Folder);
                    self.scan(original.clone()).await?;
                }
                Some(EntryKind::File) => {
                    let kind = if original.is_note() {
                        NodeKind::Note
                    } else {
                        NodeKind::File
                    };
                    self.entries.insert(original.clone(), kind);
                    if kind == NodeKind::Note
                        && let Some(bytes) = self.storage.read(&original).await?
                    {
                        self.fingerprints
                            .insert(original.clone(), content_hash(&bytes));
                    }
                }
                None => {}
            }
        }
        Ok(original)
    }

    /// Drops `path` and everything inside it from the index.
    fn unindex(&mut self, path: &VaultPath) {
        self.entries.retain(|entry, _| !entry.starts_with(path));
        self.fingerprints
            .retain(|entry, _| !entry.starts_with(path));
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
        let existing = self.entries.iter().find(|(path, kind)| {
            **kind == NodeKind::Note && Some(*path) != except && name_key(path) == key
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
        path.is_root() || self.entries.get(path) == Some(&NodeKind::Folder)
    }

    /// Saves `text` as the note at `path`, creating the note (and its
    /// folders) when it does not exist yet.
    pub async fn write_note(&mut self, path: &VaultPath, text: &str) -> Result<()> {
        if !path.is_note() || self.ignore.is_ignored(path) {
            return Err(Error::NotANote(path.clone()));
        }
        if let Some(NodeKind::Folder) = self.entries.get(path) {
            return Err(Error::NotANote(path.clone()));
        }
        self.storage.write(path, text.as_bytes()).await?;
        let mut parent = path.parent();
        while let Some(folder) = parent.filter(|folder| !folder.is_root()) {
            parent = folder.parent();
            self.entries.insert(folder, NodeKind::Folder);
        }
        self.entries.insert(path.clone(), NodeKind::Note);
        self.fingerprints
            .insert(path.clone(), content_hash(text.as_bytes()));
        self.index_aliases(path, text);
        self.index_headings(path, text);
        Ok(())
    }

    /// Records the aliases in `text`, the note at `path`.
    fn index_aliases(&mut self, path: &VaultPath, text: &str) {
        let header = NoteHeader::parse(text);
        let aliases: Vec<String> = header
            .properties()
            .aliases()
            .into_iter()
            .map(str::to_owned)
            .collect();
        if aliases.is_empty() {
            self.aliases.remove(path);
        } else {
            self.aliases.insert(path.clone(), aliases);
        }
    }

    /// Records the headings in `text`, the note at `path`, so a link's
    /// `#heading` fragment can be matched against them (issue #63).
    fn index_headings(&mut self, path: &VaultPath, text: &str) {
        let headings = extract_headings(text);
        if headings.is_empty() {
            self.headings.remove(path);
        } else {
            self.headings.insert(path.clone(), headings);
        }
    }

    /// The headings in the note at `path` (issue #63): each `=` heading, with
    /// its text and, when it has one, its Typst label. Empty for a note
    /// without headings, and for anything that is not a note or not there —
    /// as with the alias index, an entry that outlived its note is never
    /// returned.
    pub fn note_headings(&self, path: &VaultPath) -> Vec<Heading> {
        if self.entries.get(path) != Some(&NodeKind::Note) {
            return Vec::new();
        }
        self.headings.get(path).cloned().unwrap_or_default()
    }

    /// What the link `target`, written in the note at `from`, points at
    /// (ADR-0021). The target is the text after `rocky:`, in one of four
    /// forms:
    ///
    /// - a bare note name (`Ideas`), matching note names and aliases, and
    ///   the names of other files (`report.pdf`);
    /// - the shortest unique path (`Work/Ideas`), matching the end of a
    ///   path at a folder boundary, with or without `.typ`;
    /// - a vault-root path (`/Work/Ideas.typ`);
    /// - a path relative to `from`'s folder (`../Work/Ideas.typ`).
    ///
    /// A target that matches several notes or files is ambiguous, never
    /// resolved silently. An optional `#heading` follows the target; a
    /// heading alone (`#intro`) points into `from` itself. Matching is
    /// exact, case included: the fragment matches a heading's label first
    /// and its text second (issue #63), and the [`ResolvedLink`] carries
    /// the heading it matched, or none when the fragment matches nothing.
    pub fn resolve_link(&self, from: &VaultPath, target: &str) -> ResolvedLink {
        let Target { path, heading } = Target::parse(target);
        let resolution = if path.is_empty() {
            match heading {
                Some(_) => Resolution::Resolved(from.clone()),
                None => Resolution::Missing,
            }
        } else if path.starts_with("./") || path.starts_with("../") {
            let folder = from.parent().unwrap_or(VaultPath::ROOT);
            join_relative(&folder, path).map_or(Resolution::Missing, |path| self.exact(&path))
        } else if path.starts_with('/') {
            VaultPath::new(path).map_or(Resolution::Missing, |path| self.exact(&path))
        } else {
            self.by_name_or_path(path)
        };
        let heading = heading.and_then(|fragment| match &resolution {
            Resolution::Resolved(note) => {
                let headings: &[Heading] = self.headings.get(note).map_or(&[], Vec::as_slice);
                match_heading(headings, fragment).cloned()
            }
            _ => None,
        });
        ResolvedLink {
            resolution,
            heading,
        }
    }

    /// The note or file at `path`, or the note at `path` + `.typ`.
    fn exact(&self, path: &VaultPath) -> Resolution {
        let is_file = matches!(
            self.entries.get(path),
            Some(NodeKind::Note | NodeKind::File)
        );
        if is_file {
            return Resolution::Resolved(path.clone());
        }
        match VaultPath::new(&format!("{path}.typ")) {
            Ok(note) if !path.is_root() && self.entries.get(&note) == Some(&NodeKind::Note) => {
                Resolution::Resolved(note)
            }
            _ => Resolution::Missing,
        }
    }

    /// Every note or file whose path ends with `path` (with or without
    /// `.typ`) at a folder boundary, and, for a bare name, every note with
    /// it as an alias.
    fn by_name_or_path(&self, path: &str) -> Resolution {
        let note = format!("{path}.typ");
        let ends_with = |entry: &str, tail: &str| {
            entry == tail
                || entry
                    .strip_suffix(tail)
                    .is_some_and(|head| head.ends_with('/'))
        };
        let mut candidates: Vec<VaultPath> = self
            .entries
            .iter()
            .filter(|(entry, kind)| match kind {
                NodeKind::Folder => false,
                NodeKind::Note => {
                    ends_with(entry.as_str(), &note) || ends_with(entry.as_str(), path)
                }
                NodeKind::File => ends_with(entry.as_str(), path),
            })
            .map(|(entry, _)| entry.clone())
            .collect();
        if !path.contains('/') {
            candidates.extend(
                self.aliases
                    .iter()
                    .filter(|(entry, aliases)| {
                        self.entries.get(*entry) == Some(&NodeKind::Note)
                            && aliases.iter().any(|alias| alias == path)
                    })
                    .map(|(entry, _)| entry.clone()),
            );
        }
        candidates.sort();
        candidates.dedup();
        match candidates.len() {
            0 => Resolution::Missing,
            1 => Resolution::Resolved(candidates.remove(0)),
            _ => Resolution::Ambiguous(candidates),
        }
    }

    /// The target a new link to `path`, written in the note at `from`, should
    /// carry, in the workspace setting's style (ADR-0021): the shortest
    /// target (the bare note name when it is unique, else the shortest
    /// unique path), a vault-root path (`/Work/Ideas.typ`) or a path
    /// relative to `from` (`../Work/Ideas.typ`). An optional `#heading`
    /// follows the target; this is the target without one.
    pub fn link_target(&self, from: &VaultPath, path: &VaultPath) -> String {
        match self.settings.link_target {
            LinkTargetStyle::Shortest => self.shortest_target(path),
            LinkTargetStyle::VaultRoot => format!("/{}", path),
            LinkTargetStyle::Relative => relative_target(from, path),
        }
    }

    /// The shortest target for `path`: the first suffix of its path that
    /// resolves to exactly this file. A note's suffix drops its `.typ`
    /// (`Work/Ideas`, not `Work/Ideas.typ`).
    fn shortest_target(&self, path: &VaultPath) -> String {
        let segments: Vec<&str> = path.segments().collect();
        for start in 0..segments.len() {
            let suffix = segments[start..].join("/");
            let bare = suffix.strip_suffix(".typ").unwrap_or(suffix.as_str());
            // The bare name first (a note's shortest form), then the suffix
            // as it is on disk (a file's name).
            for candidate in [bare, suffix.as_str()] {
                if matches!(
                    self.by_name_or_path(candidate),
                    Resolution::Resolved(found) if found == *path
                ) {
                    return candidate.to_owned();
                }
            }
        }
        // The file's own name always resolves to itself; this is never
        // reached, but a target is better than a panic.
        path.as_str().to_owned()
    }

    /// The header of the note at `path`: its properties, and why they could
    /// not be read in full when they could not (the note still renders).
    pub async fn read_properties(&self, path: &VaultPath) -> Result<NoteHeader> {
        Ok(NoteHeader::parse(&self.read_note(path).await?))
    }

    /// Replaces the properties of the note at `path`, keeping the rest of
    /// its text as it is.
    pub async fn write_properties(
        &mut self,
        path: &VaultPath,
        properties: &Properties,
    ) -> Result<()> {
        let text = self.read_note(path).await?;
        let text = properties.write_to(&text)?;
        self.write_note(path, &text).await
    }

    /// The `rocky:` links in the note at `path`, in source order.
    pub async fn links(&self, path: &VaultPath) -> Result<Vec<Link>> {
        Ok(extract_links(&self.read_note(path).await?))
    }

    /// The notes that link to the note at `path`, each by its path and sorted
    /// (issue #65): every note whose text carries a `rocky:` link that
    /// resolves to `path` (ADR-0021), however the target is written — a name,
    /// a path, or one with a `#heading` fragment. A link that resolves to
    /// several notes or to nothing points at none of them, a note that links
    /// to itself is not its own backlink, and only notes link: files never
    /// appear as backlinks.
    pub async fn backlinks(&self, path: &VaultPath) -> Result<Vec<VaultPath>> {
        let mut sources: Vec<VaultPath> = self
            .entries
            .iter()
            .filter(|(_, kind)| matches!(kind, NodeKind::Note))
            .filter(|&(entry, _)| entry != path)
            .map(|(entry, _)| entry.clone())
            .collect();
        sources.sort();
        let mut backlinks = Vec::new();
        for source in sources {
            let links = extract_links(&self.read_note(&source).await?);
            if links.iter().any(|link| {
                matches!(
                    self.resolve_link(&source, &link.target).resolution,
                    Resolution::Resolved(found) if found == *path
                )
            }) {
                backlinks.push(source);
            }
        }
        Ok(backlinks)
    }

    /// The display title of the note at `path`: its `title` property, else
    /// its note name.
    pub async fn title(&self, path: &VaultPath) -> Result<String> {
        let header = self.read_properties(path).await?;
        let name = path.name();
        let name = name.strip_suffix(".typ").unwrap_or(name);
        Ok(header.title_or(name).to_owned())
    }
}

/// `path` relative to `from`'s folder, with `./` or `../` segments, as a
/// link target (`../Work/Ideas.typ`, `./Ideas.typ`).
fn relative_target(from: &VaultPath, path: &VaultPath) -> String {
    let parent = from.parent();
    let here: Vec<&str> = match &parent {
        Some(folder) => folder.segments().collect(),
        None => Vec::new(),
    };
    let there: Vec<&str> = path.segments().collect();
    let common = here
        .iter()
        .zip(there.iter())
        .take_while(|(a, b)| a == b)
        .count();
    let mut target = String::new();
    for _ in common..here.len() {
        target += "../";
    }
    if common == here.len() {
        target += "./";
    }
    target += &there[common..].join("/");
    target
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

/// A note's content hash: FNV-1a over its bytes, so an external edit is seen
/// even when the note's size does not change.
fn content_hash(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}
