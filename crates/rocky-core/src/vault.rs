use std::collections::BTreeMap;

use crate::ignore::IgnoreRules;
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
            self.move_entry(path, &target).await?;
            return Ok(target);
        };
        if folder.name() == name {
            return Ok(path.clone());
        }
        let note = self.folder_note(&folder);
        let parent = folder.parent().unwrap_or(VaultPath::ROOT);
        let target = self.new_child(&parent, name, "").await?;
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
            self.entries.insert(VaultPath::new(&format!("{to}{rest}"))?, kind);
        }
        Ok(())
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
