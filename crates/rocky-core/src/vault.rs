use std::collections::BTreeMap;

use crate::ignore::IgnoreRules;
use crate::tree::{self, NodeKind, TreeNode};
use crate::{EntryKind, Error, NoteHeader, Properties, Result, Storage, VaultPath};

/// An open vault: its storage backend plus the vault index built from it.
///
/// The index lives in memory and is rebuilt on [`Vault::open`]; the files in
/// storage stay the source of truth.
pub struct Vault<S> {
    storage: S,
    ignore: IgnoreRules,
    /// Every indexed folder, note and file (not the root).
    entries: BTreeMap<VaultPath, NodeKind>,
}

impl<S: Storage> Vault<S> {
    /// Opens the vault kept in `storage` and builds its index. `.rocky/` and
    /// `.git/` are never indexed, nor is anything matching an ignore pattern
    /// from the workspace settings (`.rocky/settings.json`).
    pub async fn open(storage: S) -> Result<Self> {
        let ignore = IgnoreRules::load(&storage).await?;
        let mut vault = Self {
            storage,
            ignore,
            entries: BTreeMap::new(),
        };
        vault.scan().await?;
        Ok(vault)
    }

    async fn scan(&mut self) -> Result<()> {
        let mut folders = vec![VaultPath::ROOT];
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
        Ok(())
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

    /// The display title of the note at `path`: its `title` property, else
    /// its note name.
    pub async fn title(&self, path: &VaultPath) -> Result<String> {
        let header = self.read_properties(path).await?;
        let name = path.name();
        let name = name.strip_suffix(".typ").unwrap_or(name);
        Ok(header.title_or(name).to_owned())
    }
}
