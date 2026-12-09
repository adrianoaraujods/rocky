use std::collections::BTreeMap;

use crate::ignore::IgnoreRules;
use crate::links::{Link, Resolution, ResolvedLink, Target, extract_links, join_relative};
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
    /// Each note's aliases (from its `aliases` property), which links
    /// resolve to as well as its note name. Notes without any are left out.
    aliases: BTreeMap<VaultPath, Vec<String>>,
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
            aliases: BTreeMap::new(),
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
                if kind == NodeKind::Note
                    && let Some(bytes) = self.storage.read(&path).await?
                {
                    self.index_aliases(&path, &String::from_utf8_lossy(&bytes));
                }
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
            let moved_to = VaultPath::new(&format!("{target}{rest}"))?;
            if let Some(aliases) = self.aliases.remove(&entry) {
                self.aliases.insert(moved_to.clone(), aliases);
            }
            self.entries.insert(moved_to, kind);
        }
        Ok(target)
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
        self.index_aliases(path, text);
        Ok(())
    }

    /// Records the aliases in `text`, the note at `path`.
    fn index_aliases(&mut self, path: &VaultPath, text: &str) {
        let header = NoteHeader::parse(text);
        let aliases: Vec<String> = header
            .properties()
            .aliases()
            .into_iter()
            .map(str::to_owned)
            .collect();
        if aliases.is_empty() {
            self.aliases.remove(path);
        } else {
            self.aliases.insert(path.clone(), aliases);
        }
    }

    /// What the link `target`, written in the note at `from`, points at
    /// (ADR-0021). The target is the text after `rocky:`, in one of four
    /// forms:
    ///
    /// - a bare note name (`Ideas`), matching note names and aliases, and
    ///   the names of other files (`report.pdf`);
    /// - the shortest unique path (`Work/Ideas`), matching the end of a
    ///   path at a folder boundary, with or without `.typ`;
    /// - a vault-root path (`/Work/Ideas.typ`);
    /// - a path relative to `from`'s folder (`../Work/Ideas.typ`).
    ///
    /// A target that matches several notes or files is ambiguous, never
    /// resolved silently. An optional `#heading` follows the target; a
    /// heading alone (`#intro`) points into `from` itself. Matching is
    /// exact, case included.
    pub fn resolve_link(&self, from: &VaultPath, target: &str) -> ResolvedLink {
        let Target { path, heading } = Target::parse(target);
        let resolution = if path.is_empty() {
            match heading {
                Some(_) => Resolution::Resolved(from.clone()),
                None => Resolution::Missing,
            }
        } else if path.starts_with("./") || path.starts_with("../") {
            let folder = from.parent().unwrap_or(VaultPath::ROOT);
            join_relative(&folder, path).map_or(Resolution::Missing, |path| self.exact(&path))
        } else if path.starts_with('/') {
            VaultPath::new(path).map_or(Resolution::Missing, |path| self.exact(&path))
        } else {
            self.by_name_or_path(path)
        };
        ResolvedLink {
            resolution,
            heading: heading.map(str::to_owned),
        }
    }

    /// The note or file at `path`, or the note at `path` + `.typ`.
    fn exact(&self, path: &VaultPath) -> Resolution {
        let is_file = matches!(
            self.entries.get(path),
            Some(NodeKind::Note | NodeKind::File)
        );
        if is_file {
            return Resolution::Resolved(path.clone());
        }
        match VaultPath::new(&format!("{path}.typ")) {
            Ok(note) if !path.is_root() && self.entries.get(&note) == Some(&NodeKind::Note) => {
                Resolution::Resolved(note)
            }
            _ => Resolution::Missing,
        }
    }

    /// Every note or file whose path ends with `path` (with or without
    /// `.typ`) at a folder boundary, and, for a bare name, every note with
    /// it as an alias.
    fn by_name_or_path(&self, path: &str) -> Resolution {
        let note = format!("{path}.typ");
        let ends_with = |entry: &str, tail: &str| {
            entry == tail
                || entry
                    .strip_suffix(tail)
                    .is_some_and(|head| head.ends_with('/'))
        };
        let mut candidates: Vec<VaultPath> = self
            .entries
            .iter()
            .filter(|(entry, kind)| match kind {
                NodeKind::Folder => false,
                NodeKind::Note => {
                    ends_with(entry.as_str(), &note) || ends_with(entry.as_str(), path)
                }
                NodeKind::File => ends_with(entry.as_str(), path),
            })
            .map(|(entry, _)| entry.clone())
            .collect();
        if !path.contains('/') {
            candidates.extend(
                self.aliases
                    .iter()
                    .filter(|(entry, aliases)| {
                        self.entries.get(*entry) == Some(&NodeKind::Note)
                            && aliases.iter().any(|alias| alias == path)
                    })
                    .map(|(entry, _)| entry.clone()),
            );
        }
        candidates.sort();
        candidates.dedup();
        match candidates.len() {
            0 => Resolution::Missing,
            1 => Resolution::Resolved(candidates.remove(0)),
            _ => Resolution::Ambiguous(candidates),
        }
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

    /// The `rocky:` links in the note at `path`, in source order.
    pub async fn links(&self, path: &VaultPath) -> Result<Vec<Link>> {
        Ok(extract_links(&self.read_note(path).await?))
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
