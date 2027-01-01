//! Finding what changed in the vault outside Rocky, a step at a time.

use super::dictionary::dictionary_path;
use super::*;
use crate::contain::contained_async;
use crate::storage::{Changed, Changes};

impl<S: Storage> Vault<S> {
    /// Reconciles the index with storage (the snapshot-and-diff reconciler of
    /// ADR-0004) and reports what changed since the index was last in step as
    /// an [`IndexDelta`]: paths, never file bytes. `None` when nothing changed.
    ///
    /// It lists every folder, whatever [`Storage::changes`] says, but reads only
    /// the files whose [`FileVersion`] is new, so a sweep of a large vault that
    /// nobody touched costs little. When it fails the index stays as it was, and the next
    /// sweep reports what this one would have.
    ///
    /// It holds the vault until it is done; the watcher uses
    /// [`Vault::sweep_step`], which does not.
    pub async fn rescan(&mut self) -> Result<Option<IndexDelta>> {
        self.index.track_edits();
        self.due = Due::Anywhere;
        self.sweep = Some(Sweep::default());
        loop {
            if let SweepStep::Done(delta) = self.step(FOLDERS, BATCH).await? {
                return Ok(delta);
            }
        }
    }

    /// Does the next small part of the watcher's sweep: [`Vault::rescan`], in
    /// steps, and only of the folders that something changed in where storage
    /// knows them ([`Storage::changes`]). A whole sweep of a large vault can take seconds, so the watcher
    /// lets waiting calls go first between two steps. What Rocky itself changes
    /// meanwhile is left as it is, for the next sweep to look at.
    pub async fn sweep_step(&mut self) -> Result<SweepStep> {
        // Nothing that needs the notes is answered before they are all read.
        let step = if self.indexed {
            self.step(LISTS, READS).await
        } else {
            self.step(FIRST_LISTS, FIRST_READS).await
        }?;
        match step {
            // It is not in the index, as nothing in `.rocky/` is.
            SweepStep::Done(delta) if self.dictionary_changed().await => {
                let mut delta = delta.unwrap_or_default();
                delta.changed.insert(0, dictionary_path()?);
                Ok(SweepStep::Done(Some(delta)))
            }
            step => Ok(step),
        }
    }

    /// Lists up to `folders` folders, or reads up to `files` files, or, once there is
    /// nothing left of either, brings the index up to date. A step that fails
    /// ends its sweep.
    async fn step(&mut self, folders: usize, files: usize) -> Result<SweepStep> {
        // Whoever watches the vault goes on, with a new sweep.
        contained_async(self.next_step(folders, files))
            .await
            .unwrap_or_else(|| {
                Err(Error::Storage(
                    "the vault could not be read, because of a bug in Rocky".into(),
                ))
            })
    }

    async fn next_step(&mut self, folders: usize, files: usize) -> Result<SweepStep> {
        let mut sweep = match self.sweep.take() {
            Some(sweep) => sweep,
            None => {
                // A sweep that does not get to its end is made up for by one of
                // everything: what storage told of is told once.
                let due = std::mem::replace(&mut self.due, Due::Anywhere);
                let changes = self.storage.changes();
                self.watched = changes != Changes::Unwatched;
                let sweep = match (due, changes) {
                    (Due::In(mut due), Changes::In(changed)) => {
                        due.extend(changed);
                        self.sweep_of(due)
                    }
                    _ => Sweep::default(),
                };
                if sweep.folders.is_empty() {
                    self.due = Due::In(Vec::new());
                    return Ok(SweepStep::Done(None));
                }
                self.index.track_edits();
                sweep
            }
        };
        if !sweep.folders.is_empty() {
            let first = sweep.folders.len().saturating_sub(folders);
            let folders = sweep.folders.split_off(first);
            // A sweep that takes turns with calls goes on for as long as the
            // vault is open, and leaves the other cores alone.
            let listings = if folders.len() > LISTS {
                self.storage.list_all(&folders).await
            } else {
                join_all(folders.iter().map(|folder| self.storage.list(folder))).await
            };
            // The folder that others are in comes first: see `Only::is_gone`.
            for (folder, listing) in folders.iter().zip(listings).rev() {
                let listing = listing.map(|entries| self.indexable(folder, &entries));
                self.list_into(&mut sweep, folder, listing)?;
            }
            if !self.indexed {
                self.take_versions(&mut sweep.behind);
            }
        } else if !sweep.behind.is_empty() {
            // From the end, or what is left would be moved along each time.
            let rest = sweep.behind.len() - one_step(&sweep.behind, files);
            let batch = sweep.behind.split_off(rest);
            self.read_into(&mut sweep, batch).await?;
        } else {
            return Ok(SweepStep::Done(self.finish(sweep)));
        }
        self.sweep = Some(sweep);
        Ok(SweepStep::More)
    }

    /// Leaves out of `behind`, in the first sweep of a vault that was only
    /// listed, the files of which only the version is not known yet. They are
    /// most of a vault of code, and would all be looked at in its last step.
    fn take_versions(&mut self, behind: &mut Vec<Found>) {
        let found = std::mem::take(behind);
        for file in found {
            let known = file.kind == NodeKind::File
                && self.index.kind(&file.path) == Some(NodeKind::File)
                && !is_spreadsheet(&file.path)
                && !self.needs_reading(&file);
            if !known || !self.index.set_first_version(&file.path, file.version) {
                behind.push(file);
            }
        }
    }

    /// A sweep of the folders in `changed` that the index knows. Any other is
    /// found by listing the one it is in, or does not belong to the vault.
    fn sweep_of(&self, changed: Vec<Changed>) -> Sweep {
        let mut sweep = Sweep {
            folders: Vec::new(),
            only: Some(Only::default()),
            ..Sweep::default()
        };
        let only = sweep.only.get_or_insert_default();
        for Changed { path, anew } in changed {
            if !path.is_root() && self.index.kind(&path) != Some(NodeKind::Folder) {
                continue;
            }
            if anew {
                only.anew.insert(path.clone());
            }
            if only.asked.insert(path.clone()) {
                sweep.folders.push(path);
            }
        }
        // They are taken from the end, each before what is in it.
        sweep.folders.sort_by(|one, other| other.cmp(one));
        sweep
    }

    /// How long the watcher waits after a sweep that took `sweep`, and that
    /// `found` something or not. Where storage tells what changes, a sweep that
    /// finds nothing costs next to nothing, so one comes soon after a change;
    /// and those of a burst of changes, such as an install, are told together.
    /// Elsewhere, see [`sweep_pause`].
    pub fn pause_after(&self, sweep: Duration, found: bool) -> Duration {
        if !self.watched {
            return sweep_pause(sweep);
        }
        let least = if found { 1000 } else { 250 };
        (sweep * 2).clamp(Duration::from_millis(least), Duration::from_secs(5))
    }

    /// Adds what storage holds in `folder`, its `listing`. One that cannot be
    /// listed, unless it is the vault itself, does not stand in the way of the
    /// others: what was known of it is kept.
    pub(super) fn list_into(
        &self,
        sweep: &mut Sweep,
        folder: &VaultPath,
        listing: Result<Vec<Found>>,
    ) -> Result<()> {
        if let Some(only) = &sweep.only
            && (only.is_gone(folder, &sweep.seen) || only.gone.contains(folder))
        {
            return Ok(());
        }
        let listing = match listing {
            // Deleted since its parent was listed.
            Err(Error::NotFound(_)) if !folder.is_root() => {
                sweep.seen.remove(folder);
                if let Some(only) = &mut sweep.only {
                    only.gone.insert(folder.clone());
                }
                return Ok(());
            }
            Err(error) if !folder.is_root() => {
                // Only those not seen in a folder that was listed are removed.
                if sweep.only.is_none() {
                    sweep.seen.extend(self.index.inside(folder));
                }
                sweep
                    .unreadable
                    .insert(folder.clone(), reason(folder, error));
                return Ok(());
            }
            listing => listing?,
        };
        if let Some(only) = &mut sweep.only {
            only.listed.insert(folder.clone());
        }
        for found in listing {
            sweep.seen.insert(found.path.clone());
            let known = self.index.kind(&found.path);
            let wanted = match &mut sweep.only {
                None => true,
                Some(only) => {
                    if known == Some(NodeKind::Folder) && found.kind != NodeKind::Folder {
                        only.gone.insert(found.path.clone());
                    }
                    found.kind == NodeKind::Folder
                        && (known != Some(NodeKind::Folder) || only.is_anew(&found.path))
                        && only.asked.insert(found.path.clone())
                }
            };
            if found.kind == NodeKind::Folder && wanted {
                sweep.folders.push(found.path.clone());
            }
            if !self.is_current(&found) {
                sweep.behind.push(found);
            }
        }
        Ok(())
    }

    /// What storage holds directly in `folder` that belongs in the index.
    pub(super) async fn listing(&self, folder: &VaultPath) -> Result<Vec<Found>> {
        Ok(self.indexable(folder, &self.storage.list(folder).await?))
    }

    fn indexable(&self, folder: &VaultPath, entries: &[DirEntry]) -> Vec<Found> {
        indexable(&self.ignore, &self.types, folder, entries)
    }

    /// Reads what the index needs of `files`.
    pub(super) async fn read_into(&self, sweep: &mut Sweep, files: Vec<Found>) -> Result<()> {
        let (sheets, files): (Vec<_>, Vec<_>) = files
            .into_iter()
            .partition(|file| file.kind == NodeKind::File && is_spreadsheet(&file.path));
        self.read_sheets_into(sweep, sheets).await?;
        let mut bytes = Vec::with_capacity(files.len());
        let at_once = if self.indexed { READS } else { FIRST_READS };
        for files in files.chunks(at_once) {
            bytes.extend(self.read_found(files).await);
        }
        let mut read = Vec::with_capacity(files.len());
        for (mut file, bytes) in files.into_iter().zip(bytes) {
            match bytes {
                Ok(Read::Bytes(bytes)) => read.push((file, Some(bytes))),
                Ok(Read::NotNeeded) => read.push((file, None)),
                Ok(Read::Gone) => {
                    sweep.seen.remove(&file.path);
                }
                Err(error) => {
                    let reason = reason(&file.path, error);
                    sweep.unreadable.insert(file.path.clone(), reason);
                    // What is known of it is kept, for the sweep that can read
                    // it to compare with.
                    if self.index.hash(&file.path).is_some() {
                        continue;
                    }
                    // To be tried again. Until then it says nothing.
                    file.version = None;
                    sweep.updates.push(Update {
                        note: (file.kind == NodeKind::Note).then(|| NoteIndex {
                            text: Some("".into()),
                            ..NoteIndex::default()
                        }),
                        file,
                        hash: None,
                        sheet: None,
                        folder: None,
                    });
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

    /// Reads the links in `files`, spreadsheets. These can be large, as they
    /// have pictures in them, so only so many bytes are in memory at once.
    async fn read_sheets_into(&self, sweep: &mut Sweep, files: Vec<Found>) -> Result<()> {
        let mut rest = files.into_iter().peekable();
        while rest.peek().is_some() {
            let (mut now, mut size) = (Vec::new(), 0);
            while let Some(file) = rest.next_if(|file| {
                // One of unknown size goes alone.
                let bytes = file.version.map_or(SHEETS_AT_ONCE, |version| version.size);
                let fits = now.is_empty() || (now.len() < READS && size + bytes <= SHEETS_AT_ONCE);
                size += if bytes > LARGEST_FILE { 0 } else { bytes };
                fits
            }) {
                now.push(file);
            }
            let bytes = join_all(now.iter().map(|file| async {
                if is_too_large(file) {
                    return Ok(None);
                }
                self.storage.read(&file.path).await.map(Some)
            }));
            let mut read = Vec::with_capacity(now.len());
            for (file, bytes) in now.iter().zip(bytes.await) {
                read.push((file, bytes));
            }
            let read = spread(&read, |(file, bytes)| match bytes {
                Ok(None) => Some((None, SheetLinks::too_large())),
                Ok(Some(None)) => None,
                // Another program may have it to itself.
                Err(_) => Some((None, SheetLinks::refused())),
                Ok(Some(Some(bytes))) => Some((
                    Some(content_hash(bytes)),
                    SheetLinks::read(&file.path, bytes),
                )),
            });
            for (mut file, read) in now.into_iter().zip(read) {
                let Some((hash, sheet)) = read else {
                    sweep.seen.remove(&file.path);
                    continue;
                };
                if sheet == SheetLinks::refused() {
                    // What is known of it is kept, for the sweep that can read
                    // it to compare with.
                    if self.index.hash(&file.path).is_some() {
                        continue;
                    }
                    // To be tried again.
                    file.version = None;
                }
                sweep.updates.push(Update {
                    file,
                    hash,
                    note: None,
                    sheet: Some(sheet),
                    folder: None,
                });
            }
        }
        Ok(())
    }

    /// Brings the index up to date with what the sweep found, and reports
    /// what that changed.
    pub(super) fn finish(&mut self, mut sweep: Sweep) -> Option<IndexDelta> {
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
        let mut removed = match &sweep.only {
            None => {
                let entries = self.index.entries().keys();
                entries
                    .filter(|entry| !sweep.seen.contains(*entry))
                    .cloned()
                    .collect()
            }
            Some(only) => self.gone_from(only, &sweep.seen),
        };
        removed.retain(|entry| !newer(entry) && !holds_edits.contains(entry));
        let mut delta = IndexDelta {
            removed,
            ..IndexDelta::default()
        };
        // What was left as it is, for the next sweep.
        let edits = edited.iter().map(|path| Changed {
            path: path.clone(),
            anew: true,
        });
        let above: BTreeSet<VaultPath> = edited
            .iter()
            .flat_map(|path| std::iter::successors(path.parent(), VaultPath::parent))
            .collect();
        let above = above.into_iter().map(|path| Changed { path, anew: false });
        self.due = Due::In(edits.chain(above).collect());
        if delta.removed.len() + sweep.updates.len() > MANY {
            self.index.many_changes();
        }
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
        updates.retain(|Update { file, .. }| {
            sweep.seen.contains(&file.path)
                && !newer(&file.path)
                && (sweep.only.as_ref()).is_none_or(|only| !only.is_gone(&file.path, &sweep.seen))
        });
        for update in &updates {
            self.index.drop_text(&update.file.path);
        }
        for Update {
            file,
            hash,
            note,
            sheet,
            folder,
        } in updates
        {
            let path = &file.path;
            let old = self.index.content(path);
            let refused = self.unreadable.contains_key(path)
                || self.index.sheets().get(path) == Some(&SheetLinks::refused());
            match self.index.kind(path) {
                None => delta.added.push(path.clone()),
                Some(kind) if kind != file.kind => delta.changed.push(path.clone()),
                Some(_) => {
                    let known = old.hash.or_else(|| read_early.remove(path));
                    let changed = match (known, hash) {
                        (Some(old), Some(new)) => old != new,
                        // Never read before, but whoever shows it was refused too.
                        (None, Some(_)) if refused => true,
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
                _ => {
                    let path = file.path.clone();
                    self.index
                        .insert_file(file.path, file.document_type, content, note);
                    if let Some(folder) = folder {
                        self.index.set_folder(&path, folder);
                    }
                    if let Some(sheet) = sheet {
                        self.index.set_sheet(path, sheet);
                    }
                }
            }
        }
        if let Some(only) = &sweep.only {
            // Those that this sweep did not look at again.
            let before = std::mem::take(&mut self.unreadable);
            let still = before
                .into_iter()
                .filter(|(path, _)| match self.index.kind(path) {
                    None => false,
                    Some(NodeKind::Folder) => !only.asked.contains(path),
                    Some(_) => path
                        .parent()
                        .is_none_or(|folder| !only.listed.contains(&folder)),
                });
            sweep.unreadable.extend(still);
        }
        self.unreadable = sweep.unreadable;
        delta.added.sort();
        delta.changed.sort();
        let more_in_tree = first
            && (!self.index.folders().is_empty()
                || self.index.notes().values().any(|note| note.icon.is_some()));
        (more_in_tree || !delta.is_empty()).then_some(delta)
    }

    /// What the index has that is not in storage any more, in order, after a
    /// sweep of some folders that saw `seen` in them.
    fn gone_from(&self, only: &Only, seen: &BTreeSet<VaultPath>) -> Vec<VaultPath> {
        let children = only.listed.iter().flat_map(|folder| {
            let children = self.index.children(folder).into_iter();
            children.map(|(path, _)| path)
        });
        let mut gone: BTreeSet<VaultPath> = BTreeSet::new();
        for path in children
            .filter(|path| !seen.contains(*path))
            .chain(&only.gone)
        {
            let inside = self.index.inside(path).into_iter();
            // One that is a file now is still there.
            gone.extend(inside.filter(|inside| inside != path || !seen.contains(path)));
        }
        gone.into_iter().collect()
    }

    /// Reads those of `files` whose bytes the index needs.
    async fn read_found(&self, files: &[Found]) -> Vec<Result<Read>> {
        let needed: Vec<bool> = files.iter().map(|file| self.needs_reading(file)).collect();
        let wanted: Vec<&VaultPath> = files
            .iter()
            .zip(&needed)
            .filter(|(_, needed)| **needed)
            .map(|(file, _)| &file.path)
            .collect();
        let mut read = self.storage.read_all(&wanted).await.into_iter();
        needed
            .into_iter()
            .map(|needed| {
                if !needed {
                    return Ok(Read::NotNeeded);
                }
                let bytes = read.next().expect("an answer for each file")?;
                Ok(bytes.map_or(Read::Gone, Read::Bytes))
            })
            .collect()
    }

    /// Whether the index already has `found` as it is now.
    pub(super) fn is_current(&self, found: &Found) -> bool {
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
    pub(super) fn needs_reading(&self, file: &Found) -> bool {
        match file.kind {
            NodeKind::Folder => false,
            NodeKind::Note => !is_too_large(file),
            NodeKind::File if file.path.name() == FOLDER_FILE => !is_too_large(file),
            NodeKind::File => {
                // A film being copied or recorded into the vault changes until
                // it is done, and does not fit in memory.
                (!is_too_large(file)
                    && (!file.version.is_some_and(|version| version.settled)
                        || self.index.hash(&file.path).is_some()))
                    // Rocky wrote or moved it, so there is no version to go by.
                    || (self.index.hash(&file.path).is_some()
                        && self.index.content(&file.path).version.is_none())
                    || self.early_reads().contains_key(&file.path)
                    || file
                        .document_type
                        .as_ref()
                        .is_some_and(|found| self.search_text.has(found.as_str()))
            }
        }
    }

    pub(super) fn early_reads(&self) -> std::sync::MutexGuard<'_, HashMap<VaultPath, u64>> {
        self.read_early
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Remembers what the file at `path` was when it was first read, when the
    /// index has yet to look at it: whoever read it then may still show it.
    pub(super) fn note_read(&self, path: &VaultPath, bytes: &[u8]) {
        if !self.indexed {
            self.early_reads()
                .entry(path.clone())
                .or_insert_with(|| content_hash(bytes));
        }
    }
}

/// Those of `entries`, in `folder`, that belong in the index, as `folder` itself
/// does.
pub(super) fn indexable(
    ignore: &IgnoreRules,
    types: &DocumentTypes,
    folder: &VaultPath,
    entries: &[DirEntry],
) -> Vec<Found> {
    let mut listing = Vec::with_capacity(entries.len());
    for entry in entries {
        // A name that no vault path can have, such as one with a backslash.
        let Ok(path) = folder.join(&entry.name) else {
            continue;
        };
        if ignore.ignores_entry(&path) {
            continue;
        }
        // Everything in it would have one more path.
        if entry.also_at.iter().any(|at| !ignore.is_ignored(at)) {
            continue;
        }
        let (kind, document_type) = match entry.kind {
            EntryKind::Folder => (NodeKind::Folder, None),
            EntryKind::File => {
                let kind = match types.is_note(&path) {
                    true => NodeKind::Note,
                    false => NodeKind::File,
                };
                (kind, types.document_type(&path).cloned())
            }
        };
        listing.push(Found {
            path,
            kind,
            document_type,
            version: entry.version,
        });
    }
    listing
}

/// One file or folder a sweep found in storage.
pub(super) struct Found {
    pub(super) path: VaultPath,
    pub(super) kind: NodeKind,
    pub(super) document_type: Option<DocumentType>,
    pub(super) version: Option<FileVersion>,
}

/// What a sweep learned about a file or folder the index is behind on.
pub(super) struct Update {
    pub(super) file: Found,
    /// The hash of the file's bytes, when they were read.
    pub(super) hash: Option<u64>,
    pub(super) note: Option<NoteIndex>,
    /// The links in it, when it is a spreadsheet.
    pub(super) sheet: Option<SheetLinks>,
    /// What it says of its folder, when it is a folder's settings.
    pub(super) folder: Option<FolderSettings>,
}

/// A sweep under way: what is left to look at, and what it learned so far.
pub(super) struct Sweep {
    /// Folders still to list.
    pub(super) folders: Vec<VaultPath>,
    /// Everything storage holds that belongs in the index, in the folders that
    /// were listed.
    pub(super) seen: BTreeSet<VaultPath>,
    /// What tells the folders to list, when that is not all of them.
    only: Option<Only>,
    /// What the index is behind on, still to be read.
    pub(super) behind: Vec<Found>,
    pub(super) updates: Vec<Update>,
    /// The size of the note text in `updates`, and of what it replaces.
    pub(super) text_size: usize,
    pub(super) replaced_size: usize,
    /// What could not be read, and why.
    pub(super) unreadable: BTreeMap<VaultPath, String>,
}

/// Where a sweep has to look, whatever storage says.
pub(super) enum Due {
    /// Everywhere: what changed in the vault is not known.
    Anywhere,
    In(Vec<Changed>),
}

/// A sweep of the folders that something changed in, and of those new in them.
#[derive(Default)]
struct Only {
    /// The folders listed or to be listed.
    asked: BTreeSet<VaultPath>,
    /// Those of which everything inside is to be listed too.
    anew: BTreeSet<VaultPath>,
    /// Those that were listed.
    listed: BTreeSet<VaultPath>,
    /// The folders that turned out not to be there, or to be files.
    gone: BTreeSet<VaultPath>,
}

impl Only {
    /// Whether `path`, or a folder it is in, was not in the listing of the
    /// folder it should be in, going by what was `seen`.
    fn is_gone(&self, path: &VaultPath, seen: &BTreeSet<VaultPath>) -> bool {
        std::iter::successors(Some(path.clone()), VaultPath::parent).any(|path| {
            !seen.contains(&path)
                && (path.parent()).is_some_and(|folder| self.listed.contains(&folder))
        })
    }

    fn is_anew(&self, path: &VaultPath) -> bool {
        !self.anew.is_empty()
            && std::iter::successors(Some(path.clone()), VaultPath::parent)
                .any(|path| self.anew.contains(&path))
    }
}

/// Why `path` could not be read, without its name.
pub(super) fn reason(path: &VaultPath, error: Error) -> String {
    let message = match error {
        Error::Storage(message) => message,
        error => error.to_string(),
    };
    match message.strip_prefix(&format!("\"{path}\": ")) {
        Some(reason) => reason.to_owned(),
        None => message,
    }
}

impl Default for Sweep {
    fn default() -> Self {
        Self {
            folders: vec![VaultPath::ROOT],
            seen: BTreeSet::new(),
            only: None,
            behind: Vec::new(),
            updates: Vec::new(),
            text_size: 0,
            replaced_size: 0,
            unreadable: BTreeMap::new(),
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
pub(super) enum Read {
    Bytes(Vec<u8>),
    /// The index can do without its bytes.
    NotNeeded,
    /// Deleted since it was listed.
    Gone,
}

/// Folders asked of storage in one step of a sweep, for the same reason as
/// [`READS`]. Fewer, as each can hold many files.
pub(crate) const LISTS: usize = 16;

/// [`LISTS`] while a vault is read for the first time. A folder on the device is
/// listed on every core, so a step still takes a few milliseconds.
const FIRST_LISTS: usize = if cfg!(target_arch = "wasm32") {
    LISTS
} else {
    512
};

/// Folders listed in one step of a whole [`Vault::rescan`].
pub(super) const FOLDERS: usize = 1024;

/// Files asked of storage at once. A browser answers many reads together far
/// sooner than one after the other; a folder on the device takes them in turn.
pub(crate) const READS: usize = 64;

/// [`READS`] while a vault is read for the first time.
pub(super) const FIRST_READS: usize = if cfg!(target_arch = "wasm32") {
    256
} else {
    1024
};

/// The bytes of spreadsheets in memory at once, unless one has more.
const SHEETS_AT_ONCE: u64 = 32 * 1024 * 1024;

/// Files whose bytes are in memory at once while the index is built.
pub(super) const BATCH: usize = 1024;

/// Changes in one sweep from which on the index does better to look names up
/// anew.
const MANY: usize = 10_000;

/// How many of `behind`, from its end, one step reads: up to `files`, and no more spreadsheets
/// than are read at once, as calls wait for the step.
fn one_step(behind: &[Found], files: usize) -> usize {
    let mut size = 0;
    let within = behind.iter().rev().take(files).take_while(|file| {
        if file.kind == NodeKind::File && is_spreadsheet(&file.path) {
            let bytes = file.version.map_or(SHEETS_AT_ONCE, |version| version.size);
            size += if bytes > LARGEST_FILE { 0 } else { bytes };
        }
        size <= SHEETS_AT_ONCE
    });
    // One may be larger than that alone.
    within.count().max(1)
}

/// Whether `file` is not read whole into memory, unless the user asks for it.
fn is_too_large(file: &Found) -> bool {
    file.version
        .is_some_and(|version| version.size > LARGEST_FILE)
}

/// Reads what the index keeps from each file's bytes: a note without them has
/// too many.
pub(super) fn read_files(
    files: Vec<(Found, Option<Vec<u8>>)>,
    types: &DocumentTypes,
) -> Vec<Update> {
    // Parsing is most of the work of opening a vault.
    let read = spread(&files, |(file, bytes)| {
        let hash = bytes.as_deref().map(content_hash);
        let note = (file.kind == NodeKind::Note).then(|| match bytes {
            Some(bytes) => NoteIndex::read(&file.path, &text_of(bytes), types),
            None => NoteIndex::too_large(),
        });
        let folder = (file.kind == NodeKind::File && file.path.name() == FOLDER_FILE)
            .then(|| FolderSettings::read(bytes.as_deref().unwrap_or_default()));
        (hash, note, folder)
    });
    files
        .into_iter()
        .zip(read)
        .map(|((file, _), (hash, note, folder))| Update {
            file,
            hash,
            note,
            sheet: None,
            folder,
        })
        .collect()
}

/// `call` on every one of `items`, in order. Each note stands alone, so the
/// work is spread over the cores where there are threads (ADR-0016).
pub(crate) fn spread<T: Sync, R: Send>(items: &[T], call: impl Fn(&T) -> R + Sync) -> Vec<R> {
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
