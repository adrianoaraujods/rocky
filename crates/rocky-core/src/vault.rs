use std::collections::BTreeMap;

use crate::ignore::IgnoreRules;
use crate::trash::{self, TrashEntry};
use crate::tree::{self, NodeKind, TreeNode};
use crate::{EntryKind, Error, NameProblem, NoteHeader, Properties, Result, Storage, VaultPath};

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
        vault.scan(VaultPath::ROOT).await?;
        Ok(vault)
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
        self.storage.write(&path, b"").await?;
        self.entries.insert(path.clone(), NodeKind::Note);
        Ok(path)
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
    /// note renames its file. Other files are not renamed here.
    pub async fn rename(&mut self, path: &VaultPath, name: &str) -> Result<VaultPath> {
        let extension = match self.entries.get(path) {
            Some(NodeKind::Note) => ".typ",
            Some(NodeKind::Folder) => "",
            Some(NodeKind::File) => return Err(Error::NotANote(path.clone())),
            None => return Err(Error::NotFound(path.clone())),
        };
        if path.name() == format!("{name}{extension}") {
            check_name(name)?;
            return Ok(path.clone());
        }
        let parent = path.parent().unwrap_or(VaultPath::ROOT);
        let target = self.new_child(&parent, name, extension).await?;
        self.storage.rename(path, &target).await?;
        let moved: Vec<_> = self
            .entries
            .range(path.clone()..)
            .take_while(|(entry, _)| entry.as_str().starts_with(path.as_str()))
            .filter(|(entry, _)| entry.starts_with(path))
            .map(|(entry, kind)| (entry.clone(), *kind))
            .collect();
        for (entry, kind) in moved {
            self.entries.remove(&entry);
            let rest = &entry.as_str()[path.as_str().len()..];
            self.entries
                .insert(VaultPath::new(&format!("{target}{rest}"))?, kind);
        }
        Ok(target)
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
                }
                None => {}
            }
        }
        Ok(original)
    }

    /// Drops `path` and everything inside it from the index.
    fn unindex(&mut self, path: &VaultPath) {
        self.entries.retain(|entry, _| !entry.starts_with(path));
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
