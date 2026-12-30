use futures_util::future::join_all;

use crate::trash::{self, TRASH};
use crate::vault::{LISTS, READS};
use crate::{Error, Result, VaultPath};

/// Where a vault's files live (ADR-0019), modelled on Typbase's
/// `StorageBackend`. Every path is relative to the vault root.
///
/// Implementations: [`MemoryStorage`](crate::MemoryStorage) and, natively,
/// `FolderStorage` here, and a JS-backed one in `rocky-wasm` (OPFS, File
/// System Access API).
///
/// Futures are not required to be `Send`: the JS-backed backend awaits JS
/// promises, which are bound to their thread.
#[allow(async_fn_in_trait)]
pub trait Storage {
    /// The file's bytes, or `None` when no file exists at `path`.
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>>;

    /// Creates or replaces the file at `path`, creating missing folders.
    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()>;

    /// Creates the folder at `path` and any missing folders above it.
    /// Creating a folder that exists succeeds.
    async fn create_folder(&self, path: &VaultPath) -> Result<()>;

    /// Removes the file or folder (with its contents) at `path`, for good.
    /// Removing nothing succeeds. The vault never calls this to delete a
    /// user's file: it calls [`Storage::trash`].
    async fn delete(&self, path: &VaultPath) -> Result<()>;

    /// What the folder at `path` directly contains, in no particular order.
    /// Fails with [`Error::NotFound`] when there is no folder at `path`.
    async fn list(&self, path: &VaultPath) -> Result<Vec<DirEntry>>;

    /// [`Storage::list`], where the versions may be left out: a vault that is
    /// only listed ([`Vault::open_listed`](crate::Vault::open_listed)) does
    /// not need them. Backends that have to open each file to tell its version
    /// override this.
    async fn list_names(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.list(path).await
    }

    /// [`Storage::list`] of each of `folders`, in order. A backend that waits
    /// for each answer is asked for a few together; one on the device can
    /// share them out over threads.
    async fn list_all(&self, folders: &[VaultPath]) -> Vec<Result<Vec<DirEntry>>> {
        let mut listings = Vec::with_capacity(folders.len());
        for folders in folders.chunks(LISTS) {
            listings.extend(join_all(folders.iter().map(|folder| self.list(folder))).await);
        }
        listings
    }

    /// [`Storage::list_names`] of each of `folders`, in order, as
    /// [`Storage::list_all`].
    async fn list_all_names(&self, folders: &[VaultPath]) -> Vec<Result<Vec<DirEntry>>> {
        let mut listings = Vec::with_capacity(folders.len());
        for folders in folders.chunks(READS) {
            listings.extend(join_all(folders.iter().map(|folder| self.list_names(folder))).await);
        }
        listings
    }

    /// [`Storage::read`] of each of `files`, in order, all at once.
    async fn read_all(&self, files: &[&VaultPath]) -> Vec<Result<Option<Vec<u8>>>> {
        join_all(files.iter().map(|file| self.read(file))).await
    }

    /// [`Storage::list`] of a folder that is about to be copied and then
    /// deleted: fails, saying why, when it holds anything that the listing
    /// leaves out, as that would be lost.
    async fn list_whole(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.list(path).await
    }

    /// What is at `path`, or `None` when nothing is.
    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>>;

    /// Moves the file or folder at `from` (with its contents) to `to`, which
    /// must not exist yet; its parent folder must. Backends that can move
    /// in place (the native filesystem) override this; the default copies
    /// `from` to `to`, then removes `from`.
    async fn rename(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        if self.stat(to).await?.is_some() {
            return Err(Error::AlreadyExists(to.clone()));
        }
        move_by_copy(self, from, to).await
    }

    /// Copies the file at `from` to `to`, byte for byte, in a folder that exists.
    /// Fails with [`Error::AlreadyExists`] when anything is at `to`, and with
    /// [`Error::NotFound`] when no file is at `from`. A copy that fails is
    /// removed again. Backends that can copy without holding all of it in
    /// memory override this.
    async fn copy(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        let bytes = self
            .read(from)
            .await?
            .ok_or_else(|| Error::NotFound(from.clone()))?;
        if self.stat(to).await?.is_some() {
            return Err(Error::AlreadyExists(to.clone()));
        }
        match self.write(to, &bytes).await {
            Ok(()) => Ok(()),
            Err(error) => Err(match self.delete(to).await {
                Ok(()) => error,
                Err(left) => Error::Storage(format!("{error}; part of a copy is left: {left}")),
            }),
        }
    }

    /// Moves the file or folder at `from` to `to` in the vault's fallback trash,
    /// where nothing is yet, in a folder that exists: whole or, when it fails,
    /// not at all. As [`Storage::rename`], but `to` may be on another disk.
    async fn move_to_trash(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        move_by_copy(self, from, to).await
    }

    /// Moves what is at `from` in the vault's fallback trash back to `to`: as
    /// [`Storage::rename`], but the trash may be on another disk.
    async fn move_from_trash(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        self.rename(from, to).await
    }

    /// Moves the file or folder at `path` to the trash. Backends with a
    /// system trash (desktop) override this; the default is the vault's
    /// fallback trash, `.rocky/trash/`, keeping the original path.
    async fn trash(&self, path: &VaultPath) -> Result<()> {
        fallback_trash(self, path).await
    }

    /// Whether [`Storage::trash`] sends files to the operating system's
    /// trash rather than the vault's fallback trash. `false` by default.
    fn has_system_trash(&self) -> bool {
        false
    }

    /// Where something may have changed since the last call, for a sweep to look
    /// there and nowhere else. A folder counts from when it was last listed.
    /// Never leaves out a change that it could know of: by default, and wherever
    /// a backend is not sure, that is anywhere.
    fn changes(&self) -> Changes {
        Changes::Unwatched
    }
}

/// One item of a folder listing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub kind: EntryKind,
    /// Which version of the file this is, when the backend can tell without
    /// reading it. The index reads a file without one on every sweep.
    pub version: Option<FileVersion>,
    /// Of a link to a folder: the paths in the vault at which its content can
    /// be listed already, if any. The index leaves such a link out, unless
    /// those paths are ignored.
    pub also_at: Vec<VaultPath>,
}

/// What tells one version of a file from the next without reading it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileVersion {
    /// Size in bytes.
    pub size: u64,
    /// Last modification, in the backend's own unit.
    pub modified: u64,
    /// When anything about the file last changed (Unix's `ctime`), which a
    /// tool that sets the modification time cannot set. 0 when not known.
    pub changed: u64,
    /// Whether the file has been left alone for longer than the backend's
    /// clock takes to tick. Until then, another write could give it the same
    /// version, so the index goes by the file's content instead.
    pub settled: bool,
}

impl FileVersion {
    /// How long ago, in milliseconds, a file must have changed for its version
    /// to be settled: the coarsest clock in use is FAT's, of two seconds.
    pub const SETTLED_AFTER_MS: u64 = 2_500;

    /// Whether the content is the same as far as `other` can tell. Renaming a
    /// file, for one, changes `changed` and leaves the content alone.
    pub(crate) fn same_content(&self, other: &Self) -> bool {
        self.size == other.size && self.modified == other.modified
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    File,
    Folder,
}

/// What [`Storage::stat`] reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stat {
    pub kind: EntryKind,
    /// Size in bytes (0 for folders).
    pub size: u64,
    /// Last modification, in milliseconds since the Unix epoch, when known.
    pub modified: Option<u64>,
}

/// What [`Storage::changes`] tells.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Changes {
    /// The backend does not know what other programs change.
    Unwatched,
    /// It does, but this time anything may have changed.
    Anywhere,
    /// Nothing changed but in these folders.
    In(Vec<Changed>),
}

/// A folder in which something changed ([`Changes::In`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Changed {
    /// It may be gone, or be a file, or not belong to the vault.
    pub path: VaultPath,
    /// Whether another folder may have taken its place, so that everything
    /// inside it changed too, and not only what it directly contains.
    pub anew: bool,
}

/// Moves `path` under `.rocky/trash/`, at its original path, and records
/// where it came from. When something with that path is already in the
/// trash, the new arrival gets a numbered name (`Ideas (2).typ`), so nothing
/// in the trash is overwritten.
pub(crate) async fn fallback_trash<S: Storage + ?Sized>(
    storage: &S,
    path: &VaultPath,
) -> Result<()> {
    if path.is_root() || path.starts_with(&VaultPath::new(TRASH)?) {
        return Err(Error::InvalidPath(path.to_string()));
    }
    if storage.stat(path).await?.is_none() {
        return Err(Error::NotFound(path.clone()));
    }
    let mut target = VaultPath::new(&format!("{TRASH}/{path}"))?;
    let mut copy = 1;
    loop {
        while storage.stat(&target).await?.is_some() {
            copy += 1;
            target = numbered(path, copy)?;
        }
        if let Some(folder) = target.parent() {
            storage.create_folder(&folder).await?;
        }
        // First, so that whatever gets there can be restored to its place.
        trash::record(storage, &target, path).await?;
        let moved = storage.move_to_trash(path, &target).await;
        if moved.is_err() && matches!(storage.stat(&target).await, Ok(None)) {
            // It says nothing about any file, so it may stay if this fails too.
            let _ = trash::forget(storage, &target).await;
            let _ = trash::remove_empty_folders_of(storage, &target).await;
        }
        match moved {
            // A link that leads nowhere is there, which `stat` does not see.
            Err(Error::AlreadyExists(at)) if at == target => {
                copy += 1;
                target = numbered(path, copy)?;
            }
            moved => return moved,
        }
    }
}

fn numbered(path: &VaultPath, copy: u32) -> Result<VaultPath> {
    let name = path.name();
    let renamed = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => format!("{stem} ({copy}).{extension}"),
        _ => format!("{name} ({copy})"),
    };
    let parent = path.parent().unwrap_or(VaultPath::ROOT);
    let mut folder = VaultPath::new(TRASH)?;
    for segment in parent.segments() {
        folder = folder.join(segment)?;
    }
    folder.join(&renamed)
}

/// The bytes a copy holds in memory at once, unless one file has more.
const COPIED_AT_ONCE: u64 = 32 * 1024 * 1024;

/// Copies what is at `from` to `to`, where nothing is yet, and deletes it once
/// all of it is there. A copy that fails is removed again.
pub(crate) async fn move_by_copy<S: Storage + ?Sized>(
    storage: &S,
    from: &VaultPath,
    to: &VaultPath,
) -> Result<()> {
    if let Err(error) = copy_recursive(storage, from, to).await {
        return Err(match storage.delete(to).await {
            Ok(()) => error,
            Err(left) => Error::Storage(format!("{error}; part of a copy is left: {left}")),
        });
    }
    storage.delete(from).await
}

/// Copies the file or folder at `from` to `to`, many files at a time: a
/// browser answers many calls together far sooner than one after the other.
async fn copy_recursive<S: Storage + ?Sized>(
    storage: &S,
    from: &VaultPath,
    to: &VaultPath,
) -> Result<()> {
    let Some(stat) = storage.stat(from).await? else {
        return Err(Error::NotFound(from.clone()));
    };
    if stat.kind == EntryKind::File {
        return copy_file(storage, from, to).await;
    }
    let mut files = Vec::new();
    let mut folders = vec![(from.clone(), to.clone())];
    while let Some((from, to)) = folders.pop() {
        storage.create_folder(&to).await?;
        for entry in storage.list_whole(&from).await? {
            let (from, to) = (from.join(&entry.name)?, to.join(&entry.name)?);
            match entry.kind {
                EntryKind::Folder => folders.push((from, to)),
                // One of unknown size goes alone.
                EntryKind::File => files.push((
                    from,
                    to,
                    entry.version.map_or(COPIED_AT_ONCE, |version| version.size),
                )),
            }
        }
    }
    let mut rest = files.as_slice();
    while !rest.is_empty() {
        let mut size = 0;
        let fit = rest
            .iter()
            .take(READS)
            .take_while(|(_, _, bytes)| {
                size += bytes;
                size <= COPIED_AT_ONCE
            })
            .count();
        let (now, later) = rest.split_at(fit.max(1));
        let copies = now.iter().map(|(from, to, _)| copy_file(storage, from, to));
        for copied in join_all(copies).await {
            copied?;
        }
        rest = later;
    }
    Ok(())
}

async fn copy_file<S: Storage + ?Sized>(
    storage: &S,
    from: &VaultPath,
    to: &VaultPath,
) -> Result<()> {
    let bytes = storage
        .read(from)
        .await?
        .ok_or_else(|| Error::NotFound(from.clone()))?;
    storage.write(to, &bytes).await
}
