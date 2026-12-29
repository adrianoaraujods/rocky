//! The vault's fallback trash (ADR-0019): `.rocky/trash/`, for vaults with
//! no system trash (Android, the browser, the server). Trashed files keep
//! their original path inside it, and `.rocky/trash.json` records where each
//! one came from, so the Trash view can restore it there.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{DocumentTypes, EntryKind, Error, NodeKind, Result, Storage, VaultPath};

/// Where trashed files go.
pub(crate) const TRASH: &str = ".rocky/trash";

/// Where each trashed file or folder came from.
const RECORD: &str = ".rocky/trash.json";

/// One file or folder in the vault's fallback trash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    /// Where it is now, inside `.rocky/trash/`; [`Vault::restore`] takes
    /// this.
    ///
    /// [`Vault::restore`]: crate::Vault::restore
    pub path: VaultPath,
    /// The path it was deleted from, and is restored to.
    pub original: VaultPath,
    pub kind: NodeKind,
}

#[derive(Default, Serialize, Deserialize)]
struct Record {
    /// Place in the trash → original path.
    trashed: BTreeMap<VaultPath, VaultPath>,
}

fn trash_root() -> VaultPath {
    VaultPath::new(TRASH).expect("a valid vault path")
}

fn record_path() -> VaultPath {
    VaultPath::new(RECORD).expect("a valid vault path")
}

/// The record, or an empty one when it is missing or unreadable: the files
/// in the trash are then restored to their path inside it.
async fn load<S: Storage + ?Sized>(storage: &S) -> Result<Record> {
    Ok(storage
        .read(&record_path())
        .await?
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default())
}

async fn save<S: Storage + ?Sized>(storage: &S, record: &Record) -> Result<()> {
    let json = serde_json::to_vec_pretty(record)
        .map_err(|error| Error::Storage(format!("the trash record: {error}")))?;
    storage.write(&record_path(), &json).await
}

/// Records that `original` now lies at `path` in the trash.
pub(crate) async fn record<S: Storage + ?Sized>(
    storage: &S,
    path: &VaultPath,
    original: &VaultPath,
) -> Result<()> {
    let mut record = load(storage).await?;
    record.trashed.insert(path.clone(), original.clone());
    save(storage, &record).await
}

/// Takes back what [`record`] wrote about `path`.
pub(crate) async fn forget<S: Storage + ?Sized>(storage: &S, path: &VaultPath) -> Result<()> {
    let mut record = load(storage).await?;
    if record.trashed.remove(path).is_none() {
        return Ok(());
    }
    save(storage, &record).await
}

/// Every entry in the trash, by its place there. A file or empty folder in
/// the trash that no record covers (put there outside Rocky) is an entry of
/// its own, restored to its path inside the trash.
pub(crate) async fn list<S: Storage + ?Sized>(
    storage: &S,
    document_types: &DocumentTypes,
) -> Result<Vec<TrashEntry>> {
    let record = load(storage).await?;
    let mut entries = Vec::new();
    let mut folders = vec![trash_root()];
    while let Some(folder) = folders.pop() {
        let listed = match storage.list(&folder).await {
            Ok(listed) => listed,
            Err(Error::NotFound(_)) => continue,
            Err(error) => return Err(error),
        };
        for item in listed {
            let path = folder.join(&item.name)?;
            let original = match record.trashed.get(&path) {
                Some(original) => original.clone(),
                None if item.kind == EntryKind::Folder
                    && !storage.list(&path).await?.is_empty() =>
                {
                    folders.push(path);
                    continue;
                }
                None => VaultPath::new(&path.as_str()[TRASH.len() + 1..])?,
            };
            let kind = match item.kind {
                EntryKind::Folder => NodeKind::Folder,
                EntryKind::File if document_types.is_note(&original) => NodeKind::Note,
                EntryKind::File => NodeKind::File,
            };
            entries.push(TrashEntry {
                path,
                original,
                kind,
            });
        }
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

/// Moves the trash entry at `path` back to its original path, creating the
/// folders it was in, and returns that path. Never overwrites: fails with
/// [`Error::AlreadyExists`] when something is at the original path.
pub(crate) async fn restore<S: Storage + ?Sized>(
    storage: &S,
    path: &VaultPath,
    document_types: &DocumentTypes,
) -> Result<VaultPath> {
    let entry = list(storage, document_types)
        .await?
        .into_iter()
        .find(|entry| entry.path == *path)
        .ok_or_else(|| Error::NotFound(path.clone()))?;
    let original = entry.original;
    if storage.stat(&original).await?.is_some() {
        return Err(Error::AlreadyExists(original));
    }
    if let Some(parent) = original.parent().filter(|parent| !parent.is_root()) {
        storage.create_folder(&parent).await?;
    }
    storage.move_from_trash(path, &original).await?;
    forget(storage, path).await?;
    remove_empty_folders_of(storage, path).await?;
    Ok(original)
}

/// Removes the folders in the trash that only held what was at `path`.
pub(crate) async fn remove_empty_folders_of<S: Storage + ?Sized>(
    storage: &S,
    path: &VaultPath,
) -> Result<()> {
    let record = load(storage).await?;
    let root = trash_root();
    let mut parent = path.parent();
    while let Some(folder) = parent.filter(|folder| *folder != root && folder.starts_with(&root)) {
        if record.trashed.contains_key(&folder) || !is_empty(storage, &folder).await {
            break;
        }
        storage.delete(&folder).await?;
        parent = folder.parent();
    }
    Ok(())
}

/// Whether there is nothing at all in `folder`, not even what a listing leaves out.
async fn is_empty<S: Storage + ?Sized>(storage: &S, folder: &VaultPath) -> bool {
    let listed = storage.list_whole(folder).await;
    listed.is_ok_and(|entries| entries.is_empty())
}
