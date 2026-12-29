use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use crate::{DirEntry, EntryKind, Error, Result, Stat, Storage, VaultPath};

/// A vault kept in memory, for tests. Clones share the same files, so a test
/// can keep a handle and reopen the vault on it.
#[derive(Debug, Clone, Default)]
pub struct MemoryStorage {
    inner: Rc<RefCell<Files>>,
}

#[derive(Debug, Default)]
struct Files {
    files: BTreeMap<VaultPath, Vec<u8>>,
    /// Every folder except the root, which always exists.
    folders: BTreeSet<VaultPath>,
}

impl MemoryStorage {
    pub fn new() -> Self {
        Self::default()
    }

    /// A storage holding `files`, given as vault paths and contents.
    ///
    /// # Panics
    ///
    /// When a path is not a valid [`VaultPath`].
    pub fn with_files<'a>(files: impl IntoIterator<Item = (&'a str, &'a [u8])>) -> Self {
        let storage = Self::new();
        {
            let mut inner = storage.inner.borrow_mut();
            for (path, bytes) in files {
                let path = VaultPath::new(path).expect("a valid vault path");
                inner.add_parents(&path);
                inner.files.insert(path, bytes.to_vec());
            }
        }
        storage
    }
}

impl Files {
    fn add_parents(&mut self, path: &VaultPath) {
        let mut parent = path.parent();
        while let Some(folder) = parent.filter(|folder| !folder.is_root()) {
            parent = folder.parent();
            self.folders.insert(folder);
        }
    }

    fn is_folder(&self, path: &VaultPath) -> bool {
        path.is_root() || self.folders.contains(path)
    }
}

impl Storage for MemoryStorage {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        Ok(self.inner.borrow().files.get(path).cloned())
    }

    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        let mut inner = self.inner.borrow_mut();
        if inner.is_folder(path) {
            return Err(Error::Storage(format!("\"{path}\" is a folder")));
        }
        inner.add_parents(path);
        inner.files.insert(path.clone(), bytes.to_vec());
        Ok(())
    }

    async fn create_folder(&self, path: &VaultPath) -> Result<()> {
        let mut inner = self.inner.borrow_mut();
        if inner.files.contains_key(path) {
            return Err(Error::Storage(format!("\"{path}\" is a file")));
        }
        if !path.is_root() {
            inner.add_parents(path);
            inner.folders.insert(path.clone());
        }
        Ok(())
    }

    async fn delete(&self, path: &VaultPath) -> Result<()> {
        let mut inner = self.inner.borrow_mut();
        inner.files.retain(|file, _| !file.starts_with(path));
        inner.folders.retain(|folder| !folder.starts_with(path));
        Ok(())
    }

    async fn list(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        let inner = self.inner.borrow();
        if !inner.is_folder(path) {
            return Err(Error::NotFound(path.clone()));
        }
        let child = |item: &VaultPath| item.parent().as_ref() == Some(path);
        let folders = inner
            .folders
            .iter()
            .filter(|folder| child(folder))
            .map(|folder| DirEntry {
                name: folder.name().to_owned(),
                kind: EntryKind::Folder,
                version: None,
                also_at: Vec::new(),
            });
        let files = inner
            .files
            .keys()
            .filter(|file| child(file))
            .map(|file| DirEntry {
                name: file.name().to_owned(),
                kind: EntryKind::File,
                version: None,
                also_at: Vec::new(),
            });
        Ok(folders.chain(files).collect())
    }

    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>> {
        let inner = self.inner.borrow();
        Ok(if let Some(bytes) = inner.files.get(path) {
            Some(Stat {
                kind: EntryKind::File,
                size: bytes.len() as u64,
                modified: None,
            })
        } else if inner.is_folder(path) {
            Some(Stat {
                kind: EntryKind::Folder,
                size: 0,
                modified: None,
            })
        } else {
            None
        })
    }
}
