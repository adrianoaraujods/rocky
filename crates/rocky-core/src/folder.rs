use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind, Read as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "linux")]
mod watches;

use crate::storage::{Changes, fallback_trash, move_by_copy};
use crate::vault::spread;
use crate::{DirEntry, EntryKind, Error, FileVersion, Result, Stat, Storage, VaultPath};

/// A vault in a folder on the device, through `std::fs` (ADR-0016,
/// ADR-0019): desktop, Android and the self-hosted server.
///
/// Its futures do the file IO in place, without waiting on anything, and are
/// `Send`, so a `Vault<FolderStorage>` can sit behind async Tauri commands.
/// Renaming moves in place (`std::fs::rename`). Trashing uses the vault's
/// fallback trash, or the operating system's trash on desktop when asked
/// for with `FolderStorage::with_system_trash`.
#[derive(Debug, Clone)]
pub struct FolderStorage {
    root: PathBuf,
    system_trash: bool,
    #[cfg(target_os = "linux")]
    watches: Option<std::sync::Arc<watches::Watches>>,
}

impl FolderStorage {
    /// The vault in the folder at `root`, which must exist.
    pub fn new(root: impl Into<PathBuf>) -> Result<Self> {
        let root = root.into();
        if !root.is_dir() {
            return Err(Error::Storage(format!(
                "\"{}\" is not a folder",
                root.display()
            )));
        }
        Ok(Self {
            root,
            system_trash: false,
            #[cfg(target_os = "linux")]
            watches: None,
        })
    }

    /// Has the operating system tell what other programs change, from the first
    /// time that is asked for on ([`Storage::changes`]). Only on Linux, and only where
    /// it tells of everything; elsewhere this does nothing. Clones share what
    /// was told, so only one vault is to ask for it.
    #[must_use]
    pub fn watched(self) -> Self {
        #[cfg(target_os = "linux")]
        return Self {
            watches: Some(std::sync::Arc::new(watches::Watches::new())),
            ..self
        };
        #[cfg(not(target_os = "linux"))]
        self
    }

    /// Sends trashed files to the operating system's trash (the Windows
    /// Recycle Bin, the macOS Trash, the FreeDesktop trash on Linux)
    /// instead of the vault's fallback trash. Desktop only.
    #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
    #[must_use]
    pub fn with_system_trash(mut self) -> Self {
        self.system_trash = true;
        self
    }

    /// The folder holding the vault.
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn resolve(&self, path: &VaultPath) -> PathBuf {
        path.segments()
            .fold(self.root.clone(), |full, segment| full.join(segment))
    }

    /// The folders that hold what is listed at `path`, and where each really
    /// is: the vault, and every linked folder on the way there.
    fn holding(&self, path: &VaultPath) -> Vec<(VaultPath, PathBuf)> {
        let mut at = VaultPath::ROOT;
        let mut full = self.root.clone();
        let mut holding = Vec::new();
        holding.extend(fs::canonicalize(&full).map(|real| (at.clone(), real)));
        for segment in path.segments() {
            full.push(segment);
            let Ok(next) = at.join(segment) else {
                break;
            };
            at = next;
            if fs::symlink_metadata(&full).is_ok_and(|found| found.is_symlink()) {
                holding.extend(fs::canonicalize(&full).map(|real| (at.clone(), real)));
            }
        }
        holding
    }

    /// Renames, on one disk. Never replaces anything: a link that leads nowhere is
    /// not seen by [`Storage::stat`], and `fs::rename` would.
    fn move_in_place(&self, from: &VaultPath, to: &VaultPath) -> io::Result<()> {
        let (from, to) = (self.resolve(from), self.resolve(to));
        if fs::symlink_metadata(&to).is_ok() {
            return Err(ErrorKind::AlreadyExists.into());
        }
        fs::rename(from, to)
    }

    fn read_now(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        let full = self.resolve(path);
        match read_file(&full) {
            Ok(bytes) => Ok(bytes),
            Err(error) if is_missing(&error) || full.is_dir() => Ok(None),
            Err(error) => Err(failed(path, &error)),
        }
    }

    /// Follows symbolic links; broken ones are left out, and so is what has no
    /// content of its own: pipes, sockets and devices. One to a folder that is
    /// in the vault already, or that holds it, says so (`also_at`): with the
    /// `node_modules` that pnpm makes, following them all lists each file ten
    /// times over, or more with each package.
    ///
    /// Without `versions` only the names and kinds are read, which the folder
    /// itself has: a disk is asked for far less. Nothing is watched then.
    fn list_now(&self, path: &VaultPath, versions: bool) -> Result<Vec<DirEntry>> {
        let full = self.resolve(path);
        #[cfg(target_os = "linux")]
        let watches = (self.watches.as_ref()).filter(|_| versions && !is_own(path));
        // First, so that what changes while it is listed is not missed.
        #[cfg(target_os = "linux")]
        if let Some(watches) = watches {
            watches.folder(path, &full);
        }
        let entries = match fs::read_dir(&full) {
            Ok(entries) => entries,
            Err(error) if is_missing(&error) => return Err(Error::NotFound(path.clone())),
            Err(error) => return Err(failed(path, &error)),
        };
        let now = SystemTime::now();
        let mut holding = None;
        let mut listed = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| failed(path, &error))?;
            let file_type = entry.file_type();
            let link = file_type.as_ref().is_ok_and(fs::FileType::is_symlink);
            if let (false, false, Ok(found)) = (versions, link, &file_type) {
                let kind = match found {
                    found if found.is_dir() => EntryKind::Folder,
                    found if found.is_file() => EntryKind::File,
                    _ => continue,
                };
                if let Ok(name) = entry.file_name().into_string() {
                    listed.push(DirEntry {
                        name,
                        kind,
                        version: None,
                        also_at: Vec::new(),
                    });
                }
                continue;
            }
            #[cfg(target_os = "linux")]
            if let (true, Some(watches)) = (link, watches)
                && !entry.path().is_dir()
                && let Some(Ok(at)) = entry.file_name().to_str().map(|name| path.join(name))
            {
                watches.linked_file(&at, &entry.path());
            }
            let metadata = if link {
                fs::metadata(entry.path())
            } else {
                entry.metadata()
            };
            let metadata = match metadata {
                Ok(metadata) => metadata,
                // The names in the folder may be read, and nothing else of it.
                Err(error) if !link && error.kind() == ErrorKind::PermissionDenied => {
                    return Err(failed(path, &error));
                }
                Err(_) => continue,
            };
            // A pipe or a socket, which a program left there to be talked to.
            if !metadata.is_file() && !metadata.is_dir() {
                continue;
            }
            let mut also_at = Vec::new();
            if link && metadata.is_dir() {
                let Ok(target) = fs::canonicalize(entry.path()) else {
                    continue;
                };
                let holding = holding.get_or_insert_with(|| self.holding(path));
                also_at.extend(holding.iter().filter_map(|at| path_in(at, &target)));
            }
            // Names that are not UTF-8 cannot be vault paths.
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            listed.push(DirEntry {
                name,
                kind: kind(&metadata),
                version: versions.then(|| version(&metadata, now)).flatten(),
                also_at,
            });
        }
        Ok(listed)
    }
}

/// The path in the vault of the real folder `target`, going by the linked folder
/// at `at`, which really is `real`; that folder's own when `target` has it in it.
fn path_in((at, real): &(VaultPath, PathBuf), target: &Path) -> Option<VaultPath> {
    if real.starts_with(target) {
        return Some(at.clone());
    }
    let inside = target.strip_prefix(real).ok()?;
    inside
        .iter()
        .try_fold(at.clone(), |at, segment| at.join(segment.to_str()?).ok())
}

/// The file at `full`, open to be read, `None` when it is no file. A pipe is not
/// waited for: opening one to read it lasts until another program writes to it.
fn open_file(full: &Path) -> io::Result<Option<(fs::File, fs::Metadata)>> {
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits().cast_signed());
    }
    let file = options.open(full)?;
    let metadata = file.metadata()?;
    Ok(metadata.is_file().then_some((file, metadata)))
}

/// The bytes of the file at `full`, `None` when it is no file.
fn read_file(full: &Path) -> io::Result<Option<Vec<u8>>> {
    let Some((mut file, metadata)) = open_file(full)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    // Fails, rather than ending the app, when there is no room for it.
    bytes.try_reserve_exact(usize::try_from(metadata.len()).unwrap_or(usize::MAX))?;
    file.read_to_end(&mut bytes)?;
    Ok(Some(bytes))
}

/// Whether `path` is in the folder that Rocky keeps its own files in, which no
/// sweep looks at.
#[cfg(target_os = "linux")]
fn is_own(path: &VaultPath) -> bool {
    path.segments().next() == Some(".rocky")
}

fn failed(path: &VaultPath, error: &io::Error) -> Error {
    Error::Storage(format!("\"{path}\": {error}"))
}

fn is_missing(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

fn kind(metadata: &fs::Metadata) -> EntryKind {
    if metadata.is_dir() {
        EntryKind::Folder
    } else {
        EntryKind::File
    }
}

/// The file's version, as of `now`; `None` where the filesystem keeps no
/// modification times.
fn version(metadata: &fs::Metadata, now: SystemTime) -> Option<FileVersion> {
    if metadata.is_dir() {
        return None;
    }
    let modified = metadata.modified().ok()?;
    #[cfg(unix)]
    let changed = {
        use std::os::unix::fs::MetadataExt as _;
        let seconds = u64::try_from(metadata.ctime()).ok()?;
        let nanos = u32::try_from(metadata.ctime_nsec()).ok()?;
        Some(UNIX_EPOCH + Duration::new(seconds, nanos))
    };
    #[cfg(not(unix))]
    let changed: Option<SystemTime> = None;
    // A time in the future says nothing about how long ago the change was.
    let settled = now
        .duration_since(changed.unwrap_or(modified))
        .is_ok_and(|age| age > Duration::from_millis(FileVersion::SETTLED_AFTER_MS));
    Some(FileVersion {
        size: metadata.len(),
        modified: nanos(modified)?,
        changed: changed.and_then(nanos).unwrap_or_default(),
        settled,
    })
}

fn nanos(time: SystemTime) -> Option<u64> {
    u64::try_from(time.duration_since(UNIX_EPOCH).ok()?.as_nanos()).ok()
}

/// Whether moving what is at `full` to the system's trash may never end. The
/// `trash` crate 5.4.0 tries again for ever, with one more empty file in the
/// trash each time, when it has to copy a link to a folder to another disk.
#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn loops_in_system_trash(full: &Path) -> bool {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(link) = fs::symlink_metadata(full) else {
            return false;
        };
        if !link.is_symlink() || !full.is_dir() {
            return false;
        }
        let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);
        let data = data.filter(|data| data.is_absolute()).or_else(|| {
            let home = std::env::home_dir()?;
            Some(home.join(".local/share"))
        });
        // The trash may have yet to be made, in the closest folder there is.
        let trash = data.map(|data| data.join("Trash"));
        let known = trash.iter().flat_map(|trash| trash.ancestors());
        let disk = known.filter_map(|at| fs::metadata(at).ok()).next();
        disk.is_none_or(|disk| disk.dev() != link.dev())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = full;
        false
    }
}

impl Storage for FolderStorage {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        self.read_now(path)
    }

    async fn read_all(&self, files: &[&VaultPath]) -> Vec<Result<Option<Vec<u8>>>> {
        spread(files, |file| self.read_now(file))
    }

    /// Writes beside the file first and then renames over it, so a crash
    /// mid-save never leaves a half-written note.
    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        let full = self.resolve(path);
        let (Some(parent), false) = (full.parent(), path.is_root()) else {
            return Err(Error::InvalidPath(path.to_string()));
        };
        if full.is_dir() {
            return Err(Error::Storage(format!("\"{path}\" is a folder")));
        }
        fs::create_dir_all(parent).map_err(|error| failed(path, &error))?;
        let temporary = parent.join(format!(".{}.rocky-save", path.name()));
        fs::write(&temporary, bytes)
            .and_then(|()| fs::rename(&temporary, &full))
            .map_err(|error| {
                let _ = fs::remove_file(&temporary);
                failed(path, &error)
            })
    }

    async fn create_folder(&self, path: &VaultPath) -> Result<()> {
        fs::create_dir_all(self.resolve(path)).map_err(|error| failed(path, &error))
    }

    /// Never removes the vault's own folder.
    async fn delete(&self, path: &VaultPath) -> Result<()> {
        if path.is_root() {
            return Err(Error::InvalidPath(path.to_string()));
        }
        let full = self.resolve(path);
        let removed = match fs::symlink_metadata(&full) {
            Ok(metadata) if metadata.is_dir() => fs::remove_dir_all(&full),
            Ok(_) => fs::remove_file(&full),
            Err(error) => Err(error),
        };
        match removed {
            Err(error) if !is_missing(&error) => Err(failed(path, &error)),
            _ => Ok(()),
        }
    }

    /// Moves in place with `std::fs::rename`, so a folder keeps its files
    /// as they are (no copy) and the move is atomic on one filesystem.
    async fn rename(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        if from.is_root() || to.is_root() {
            return Err(Error::InvalidPath(
                if from.is_root() { from } else { to }.to_string(),
            ));
        }
        // `fs::rename` replaces a file at `to`; the contract refuses instead.
        if self.stat(to).await?.is_some() {
            return Err(Error::AlreadyExists(to.clone()));
        }
        if self.stat(from).await?.is_none() {
            return Err(Error::NotFound(from.clone()));
        }
        self.move_in_place(from, to)
            .map_err(|error| failed(from, &error))
    }

    /// Whatever its size, and with its permissions. The file is made anew or not at
    /// all, so nothing another program put there meanwhile is replaced.
    async fn copy(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        let full = self.resolve(from);
        let (mut original, metadata) = match open_file(&full) {
            Ok(Some(open)) => open,
            Ok(None) => return Err(Error::NotFound(from.clone())),
            Err(error) if is_missing(&error) || full.is_dir() => {
                return Err(Error::NotFound(from.clone()));
            }
            Err(error) => return Err(failed(from, &error)),
        };
        let target = self.resolve(to);
        let mut copy = match fs::File::create_new(&target) {
            Ok(copy) => copy,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                return Err(Error::AlreadyExists(to.clone()));
            }
            Err(error) => return Err(failed(to, &error)),
        };
        if let Err(error) = io::copy(&mut original, &mut copy).and_then(|_| copy.sync_all()) {
            drop(copy);
            let error = failed(to, &error);
            return Err(match fs::remove_file(&target) {
                Ok(()) => error,
                Err(left) => Error::Storage(format!("{error}; part of a copy is left: {left}")),
            });
        }
        // Some disks have none to set, and the copy is whole without.
        let _ = copy.set_permissions(metadata.permissions());
        Ok(())
    }

    /// In place, so that it takes along what no vault path can name and what may
    /// not be read. Only a link, whose way to its target may not hold from
    /// there, and what is on another disk than the trash are copied.
    async fn move_to_trash(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        let link = fs::symlink_metadata(self.resolve(from)).is_ok_and(|found| found.is_symlink());
        if !link {
            match self.move_in_place(from, to) {
                Err(error) if error.kind() == ErrorKind::CrossesDevices => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                    return Err(Error::AlreadyExists(to.clone()));
                }
                moved => return moved.map_err(|error| failed(from, &error)),
            }
        }
        move_by_copy(self, from, to).await
    }

    async fn move_from_trash(&self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        match self.move_in_place(from, to) {
            Err(error) if error.kind() == ErrorKind::CrossesDevices => {
                move_by_copy(self, from, to).await
            }
            moved => moved.map_err(|error| failed(from, &error)),
        }
    }

    /// The operating system's trash when set up with
    /// `FolderStorage::with_system_trash`, else the vault's fallback trash.
    /// When the system trash refuses (no trash on that drive), the file goes
    /// to the fallback trash: it is never destroyed.
    async fn trash(&self, path: &VaultPath) -> Result<()> {
        #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
        if self.system_trash && !loops_in_system_trash(&self.resolve(path)) {
            if path.is_root() {
                return Err(Error::InvalidPath(path.to_string()));
            }
            let full = self.resolve(path);
            if fs::symlink_metadata(&full).is_err() {
                return Err(Error::NotFound(path.clone()));
            }
            match trash::delete(&full) {
                Ok(()) => return Ok(()),
                Err(error) => eprintln!(
                    "rocky: the system trash refused \"{path}\" ({error}); using the vault's trash"
                ),
            }
        }
        fallback_trash(self, path).await
    }

    fn has_system_trash(&self) -> bool {
        self.system_trash
    }

    fn changes(&self) -> Changes {
        #[cfg(target_os = "linux")]
        if let Some(watches) = &self.watches {
            return watches.changes();
        }
        Changes::Unwatched
    }

    async fn list(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.list_now(path, true)
    }

    async fn list_names(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.list_now(path, false)
    }

    async fn list_whole(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        let listed = self.list_now(path, true)?;
        let full = self.resolve(path);
        let names: HashSet<&str> = listed.iter().map(|entry| entry.name.as_str()).collect();
        let refused = |name: &str, why: &str| {
            Err(Error::Storage(format!(
                "nothing was moved, as \"{path}/{name}\" cannot be copied: {why}"
            )))
        };
        for entry in fs::read_dir(&full).map_err(|error| failed(path, &error))? {
            let name = entry.map_err(|error| failed(path, &error))?.file_name();
            match name.to_str() {
                Some(name) if names.contains(name) => {}
                Some(name) => {
                    return refused(name, "it is a broken link, or neither a file nor a folder");
                }
                None => return refused(&name.to_string_lossy(), "its name is not valid UTF-8"),
            }
        }
        // Copying what is behind it could go round in circles.
        if let Some(link) = listed.iter().find(|entry| !entry.also_at.is_empty()) {
            return refused(&link.name, "it is a link to a folder of this vault");
        }
        Ok(listed)
    }

    async fn list_all(&self, folders: &[VaultPath]) -> Vec<Result<Vec<DirEntry>>> {
        spread(folders, |folder| self.list_now(folder, true))
    }

    async fn list_all_names(&self, folders: &[VaultPath]) -> Vec<Result<Vec<DirEntry>>> {
        spread(folders, |folder| self.list_now(folder, false))
    }

    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>> {
        let metadata = match fs::metadata(self.resolve(path)) {
            Ok(metadata) => metadata,
            Err(error) if is_missing(&error) => return Ok(None),
            Err(error) => return Err(failed(path, &error)),
        };
        let kind = kind(&metadata);
        Ok(Some(Stat {
            kind,
            size: if kind == EntryKind::File {
                metadata.len()
            } else {
                0
            },
            modified: metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .and_then(|since| u64::try_from(since.as_millis()).ok()),
        }))
    }
}
