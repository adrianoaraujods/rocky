use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::{DirEntry, EntryKind, Error, Result, Stat, Storage, VaultPath};

/// A vault in a folder on the device, through `std::fs` (ADR-0016,
/// ADR-0019): desktop, Android and the self-hosted server.
///
/// Its futures do the file IO in place, without waiting on anything, and are
/// `Send`, so a `Vault<FolderStorage>` can sit behind async Tauri commands.
/// Renaming moves in place (`std::fs::rename`); deleting uses the vault's
/// fallback trash for now.
#[derive(Debug, Clone)]
pub struct FolderStorage {
    root: PathBuf,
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
        Ok(Self { root })
    }

    /// The folder holding the vault.
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn resolve(&self, path: &VaultPath) -> PathBuf {
        path.segments()
            .fold(self.root.clone(), |full, segment| full.join(segment))
    }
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

impl Storage for FolderStorage {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        let full = self.resolve(path);
        if full.is_dir() {
            return Ok(None);
        }
        match fs::read(full) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if is_missing(&error) => Ok(None),
            Err(error) => Err(failed(path, &error)),
        }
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
        fs::rename(self.resolve(from), self.resolve(to)).map_err(|error| failed(from, &error))
    }

    /// Follows symbolic links; broken ones are left out.
    async fn list(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        let entries = match fs::read_dir(self.resolve(path)) {
            Ok(entries) => entries,
            Err(error) if is_missing(&error) => return Err(Error::NotFound(path.clone())),
            Err(error) => return Err(failed(path, &error)),
        };
        let mut listed = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| failed(path, &error))?;
            let Ok(metadata) = fs::metadata(entry.path()) else {
                continue;
            };
            // Names that are not UTF-8 cannot be vault paths.
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            listed.push(DirEntry {
                name,
                kind: kind(&metadata),
            });
        }
        Ok(listed)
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
