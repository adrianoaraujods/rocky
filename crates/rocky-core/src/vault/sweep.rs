//! Finding what changed in the vault outside Rocky, a step at a time.

use super::*;
use crate::contain::contained_async;

impl<S: Storage> Vault<S> {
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
            if let SweepStep::Done(delta) = self.step(FOLDERS, BATCH).await? {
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
        self.step(LISTS, if self.indexed { READS } else { FIRST_READS })
            .await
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
                self.index.track_edits();
                Sweep::default()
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
            for (folder, listing) in folders.iter().zip(listings) {
                let listing = listing.and_then(|entries| self.indexable(folder, entries));
                self.list_into(&mut sweep, folder, listing)?;
            }
        } else if !sweep.behind.is_empty() {
            let rest = sweep.behind.split_off(one_step(&sweep.behind, files));
            let batch = std::mem::replace(&mut sweep.behind, rest);
            self.read_into(&mut sweep, batch).await?;
        } else {
            return Ok(SweepStep::Done(self.finish(sweep)));
        }
        self.sweep = Some(sweep);
        Ok(SweepStep::More)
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
        let listing = match listing {
            // Deleted since its parent was listed.
            Err(Error::NotFound(_)) if !folder.is_root() => {
                sweep.seen.remove(folder);
                return Ok(());
            }
            Err(error) if !folder.is_root() => {
                sweep.seen.extend(self.index.inside(folder));
                sweep
                    .unreadable
                    .insert(folder.clone(), reason(folder, error));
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
    pub(super) async fn listing(&self, folder: &VaultPath) -> Result<Vec<Found>> {
        self.indexable(folder, self.storage.list(folder).await?)
    }

    /// Those of `entries`, in `folder`, that belong in the index, as `folder`
    /// itself does.
    pub(super) fn indexable(
        &self,
        folder: &VaultPath,
        entries: Vec<DirEntry>,
    ) -> Result<Vec<Found>> {
        let mut listing = Vec::new();
        for entry in entries {
            let path = folder.join(&entry.name)?;
            if self.ignore.ignores_entry(&path) {
                continue;
            }
            // Everything in it would have one more path.
            if entry.also_at.iter().any(|at| !self.ignore.is_ignored(at)) {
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
            let is_large = |file: &Found| {
                file.version
                    .is_some_and(|version| version.size > LARGEST_FILE)
            };
            let bytes = join_all(now.iter().map(|file| async {
                if is_large(file) {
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
                });
            }
        }
        Ok(())
    }

    /// Brings the index up to date with what the sweep found, and reports
    /// what that changed.
    pub(super) fn finish(&mut self, sweep: Sweep) -> Option<IndexDelta> {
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
                    !sweep.seen.contains(*entry) && !newer(entry) && !holds_edits.contains(*entry)
                })
                .cloned()
                .collect(),
            ..IndexDelta::default()
        };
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
        updates
            .retain(|update| sweep.seen.contains(&update.file.path) && !newer(&update.file.path));
        for update in &updates {
            self.index.drop_text(&update.file.path);
        }
        for Update {
            file,
            hash,
            note,
            sheet,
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
                    if let Some(sheet) = sheet {
                        self.index.set_sheet(path, sheet);
                    }
                }
            }
        }
        self.unreadable = sweep.unreadable;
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
            NodeKind::Note => true,
            NodeKind::File => {
                // A film being copied or recorded into the vault changes until
                // it is done, and does not fit in memory.
                let small = file
                    .version
                    .is_none_or(|version| version.size <= LARGEST_FILE);
                (small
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
}

/// A sweep under way: what is left to look at, and what it learned so far.
pub(super) struct Sweep {
    /// Folders still to list.
    pub(super) folders: Vec<VaultPath>,
    /// Everything storage holds that belongs in the index.
    pub(super) seen: BTreeSet<VaultPath>,
    /// What the index is behind on, still to be read.
    pub(super) behind: Vec<Found>,
    pub(super) updates: Vec<Update>,
    /// The size of the note text in `updates`, and of what it replaces.
    pub(super) text_size: usize,
    pub(super) replaced_size: usize,
    /// What could not be read, and why.
    pub(super) unreadable: BTreeMap<VaultPath, String>,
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

/// Folders listed in one step of a whole [`Vault::rescan`].
const FOLDERS: usize = 1024;

/// Files asked of storage at once. A browser answers many reads together far
/// sooner than one after the other; a folder on the device takes them in turn.
pub(crate) const READS: usize = 64;

/// [`READS`] while a vault is read for the first time.
pub(super) const FIRST_READS: usize = 256;

/// The bytes of spreadsheets in memory at once, unless one has more.
const SHEETS_AT_ONCE: u64 = 32 * 1024 * 1024;

/// Files whose bytes are in memory at once while the index is built.
pub(super) const BATCH: usize = 1024;

/// Changes in one sweep from which on the index does better to look names up
/// anew.
const MANY: usize = 10_000;

/// How many of `behind` one step reads: up to `files`, and no more spreadsheets
/// than are read at once, as calls wait for the step.
fn one_step(behind: &[Found], files: usize) -> usize {
    let mut size = 0;
    let within = behind.iter().take(files).take_while(|file| {
        if file.kind == NodeKind::File && is_spreadsheet(&file.path) {
            let bytes = file.version.map_or(SHEETS_AT_ONCE, |version| version.size);
            size += if bytes > LARGEST_FILE { 0 } else { bytes };
        }
        size <= SHEETS_AT_ONCE
    });
    // One may be larger than that alone.
    within.count().max(1)
}

/// Reads what the index keeps from each file's bytes.
pub(super) fn read_files(
    files: Vec<(Found, Option<Vec<u8>>)>,
    types: &DocumentTypes,
) -> Vec<Update> {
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
        .map(|((file, _), (hash, note))| Update {
            file,
            hash,
            note,
            sheet: None,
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
