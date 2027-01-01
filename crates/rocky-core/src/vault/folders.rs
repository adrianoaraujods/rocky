//! The settings of folders (ADR-0043), each in its folder's `.rocky.json`.

use super::*;
use crate::folder_items::{FolderItem, Inside, ItemsChange, by_name, clone_name};
use crate::folder_settings::{FolderChanges, FolderTemplate, problem_in, unreadable};

/// What a folder's settings are and what they leave to the folders around it
/// ([`Vault::folder_settings`]).
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct FolderDetails {
    pub settings: FolderSettings,
    /// What the folders around it say of the types that it has no template of
    /// its own for, by document type.
    pub inherited: BTreeMap<String, InheritedTemplate>,
    /// All that is in it, in the order of the tree, with the separators and
    /// links. Neither its folder note nor its settings are there.
    pub items: Vec<FolderItem>,
    /// Why its file cannot be read. It has no settings then, and none can be
    /// written.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct InheritedTemplate {
    pub template: FolderTemplate,
    /// The folder that says so.
    pub folder: VaultPath,
}

fn already_in(path: &VaultPath) -> Error {
    Error::Storage(format!("\"{path}\" is already shown there"))
}

/// The files that a change of a folder's settings wrote, as they were.
pub(super) type Written = Vec<(VaultPath, Vec<u8>)>;

impl<S: Storage> Vault<S> {
    /// The settings of `folder`, as its file is now.
    pub async fn folder_settings(&self, folder: &VaultPath) -> Result<FolderDetails> {
        if !self.is_folder(folder) {
            return Err(Error::NotFound(folder.clone()));
        }
        let mut details = FolderDetails::default();
        if let Some(bytes) = self.read_folder_file(folder).await? {
            details.problem = problem_in(&text_of(&bytes));
            details.settings = FolderSettings::read(&bytes);
        }
        details.items = self.inside(folder).ordered(&details.settings.items);
        let mut around = folder.parent();
        while let Some(folder) = around {
            around = folder.parent();
            // That of another folder is not what was asked for.
            let Ok(Some(bytes)) = self.read_folder_file(&folder).await else {
                continue;
            };
            for (of, template) in FolderSettings::read(&bytes).templates {
                if !details.settings.templates.contains_key(&of) {
                    let folder = folder.clone();
                    let entry = details.inherited.entry(of);
                    entry.or_insert(InheritedTemplate { template, folder });
                }
            }
        }
        Ok(details)
    }

    /// Changes the settings of `folder` and leaves the rest of its file as it
    /// is, byte for byte; without anything left in it there is no file. Fails,
    /// and writes nothing, when the file is not valid JSON, when `changes` name
    /// a folder note that is not a note directly in the folder, and for a title,
    /// icon or folder note of the vault itself.
    pub async fn change_folder_settings(
        &mut self,
        folder: &VaultPath,
        changes: &FolderChanges,
    ) -> Result<()> {
        if !self.is_folder(folder) {
            return Err(Error::NotFound(folder.clone()));
        }
        let file = self.folder_file(folder)?;
        let mut changes = changes.clone();
        let is_given = |text: &Option<Option<String>>| matches!(text, Some(Some(_)));
        let own = [&changes.title, &changes.icon, &changes.index];
        if folder.is_root() && own.into_iter().any(is_given) {
            return Err(Error::Storage(
                "the vault itself has no title, icon or folder note".into(),
            ));
        }
        if let Some(Some(index)) = &changes.index {
            let note = folder.join(index)?;
            if self.index.kind(&note) != Some(NodeKind::Note) {
                return Err(Error::NotFound(note));
            }
            // It is that without being chosen.
            if self.note_named_as(folder) == Some(note) {
                changes.index = Some(None);
            }
        }
        let Some(ItemsChange::Edit { from, to }) = changes.items.take() else {
            self.write_folder_file(folder, |_| changes).await?;
            return Ok(());
        };
        // What the file says now, and not what the index knows of it.
        let now = self.storage.read(&file).await?.unwrap_or_default();
        let items = FolderSettings::read(&now).items;
        let inside = self.inside(folder);
        let edited = inside.edited(&items, &from, to.as_deref());
        let edited = edited.map_err(|problem| Error::Storage(problem.into()))?;
        for target in edited
            .iter()
            .filter(|item| !items.iter().any(|known| known.name() == item.name()))
            .filter_map(FolderItem::clone_of)
        {
            self.check_clone(&target, folder)?;
        }
        changes.items = Some(ItemsChange::All(edited));
        self.write_folder_file(folder, |_| changes).await?;
        Ok(())
    }

    /// Shows the file or folder at `path` in the folder at `place` too, after
    /// what that has in its order (ADR-0043). The note at `place` has its folder
    /// do so, and becomes a folder note first if it is none (ADR-0025): then
    /// [`ChildNote::parent`] is where it is now, and the links to it are for
    /// [`Vault::apply_link_rewrites`].
    /// Fails, and changes nothing, when it is there already and when a folder
    /// would show inside itself.
    pub async fn add_clone(&mut self, path: &VaultPath, place: &VaultPath) -> Result<ChildNote> {
        match self.folder_inside(place)? {
            FolderInside::There(folder) => {
                self.show_in(path, &folder).await?;
                Ok(ChildNote {
                    path: path.clone(),
                    parent: place.clone(),
                    rewrites: Vec::new(),
                    cursor: None,
                })
            }
            FolderInside::New(folder) => {
                self.check_clone(path, place)?;
                self.fill_plain_note(place, folder, NewChild::Clone(path))
                    .await
            }
        }
    }

    pub(super) async fn show_in(&mut self, path: &VaultPath, folder: &VaultPath) -> Result<()> {
        self.check_clone(path, folder)?;
        self.folder_file(folder)?;
        let bytes = self.read_folder_file(folder).await?.unwrap_or_default();
        let name = clone_name(path);
        let items = FolderSettings::read(&bytes).items;
        if items.iter().any(|item| item.name() == Some(&name)) {
            return Err(already_in(path));
        }
        let changes = FolderChanges {
            items: Some(ItemsChange::Add(name)),
            ..FolderChanges::default()
        };
        self.write_folder_file(folder, |_| changes).await?;
        Ok(())
    }

    /// The file of `folder` to write its settings to. Fails when Rocky would not
    /// read them there.
    fn folder_file(&self, folder: &VaultPath) -> Result<VaultPath> {
        let file = folder.join(FOLDER_FILE)?;
        match self.ignore.is_ignored(&file) {
            false => Ok(file),
            true => Err(Error::Storage(format!(
                "this vault's settings ignore \"{file}\""
            ))),
        }
    }

    /// Takes the clone of `path` out of the settings of `folder`; false when
    /// they have none.
    pub(super) async fn show_no_more_in(
        &mut self,
        path: &VaultPath,
        folder: &VaultPath,
    ) -> Result<bool> {
        let changes = FolderChanges {
            items: Some(ItemsChange::Entries(vec![(clone_name(path), None)])),
            ..FolderChanges::default()
        };
        let written = self.write_folder_file(folder, |_| changes).await?;
        Ok(written.is_some())
    }

    /// Fails when what is at `path` cannot be shown at `place`, a folder or a
    /// note that is to be one.
    fn check_clone(&self, path: &VaultPath, place: &VaultPath) -> Result<()> {
        if self.index.kind(path).is_none() {
            return Err(Error::NotFound(path.clone()));
        }
        if path.parent().as_ref() == Some(place) {
            return Err(already_in(path));
        }
        self.check_not_inside_itself(path, place)
    }

    /// Fails when what is at `path` shows `place`, in it or through clones at any
    /// depth, so that it cannot be shown there.
    pub(super) fn check_not_inside_itself(
        &self,
        path: &VaultPath,
        place: &VaultPath,
    ) -> Result<()> {
        let mut seen = BTreeSet::new();
        let mut left = vec![path.clone()];
        while let Some(shown) = left.pop() {
            if place.starts_with(&shown) {
                return Err(Error::Storage(format!(
                    "\"{path}\" would be shown inside itself"
                )));
            }
            if self.index.kind(&shown) != Some(NodeKind::Folder) || seen.contains(&shown) {
                continue;
            }
            let folders = self.index.folders().iter();
            let inside = folders.filter(|(folder, _)| folder.starts_with(&shown));
            left.extend(
                inside.flat_map(|(_, settings)| {
                    settings.items.iter().filter_map(FolderItem::clone_of)
                }),
            );
            seen.insert(shown);
        }
        Ok(())
    }

    /// What is directly in `folder`, by name.
    fn inside(&self, folder: &VaultPath) -> Inside<'_> {
        let note = self.folder_note(folder);
        let mut children = self.index.children(folder);
        children.retain(|(path, _)| path.name() != FOLDER_FILE);
        children.sort_by_cached_key(|(path, kind)| by_name(*kind, path.name()));
        let (unlisted, listed) = children
            .into_iter()
            .map(|(path, _)| path)
            .partition::<Vec<_>, _>(|path| Some(*path) == note.as_ref());
        Inside {
            listed: listed.into_iter().map(VaultPath::name).collect(),
            unlisted: unlisted.into_iter().map(VaultPath::name).collect(),
        }
    }

    /// The template that a new note of `document_type`, or of the vault's
    /// default type, starts from in the folder at `place`, or inside the note
    /// there: that of the closest folder that says one. None when that is no
    /// template, or not there any more, or while templates are off.
    pub async fn new_note_template(
        &self,
        place: &VaultPath,
        document_type: Option<&DocumentType>,
    ) -> Result<Option<VaultPath>> {
        if self.settings.templates().is_none() {
            return Ok(None);
        }
        let document_type = document_type.unwrap_or(self.types.default_note_type());
        let mut folder = match self.is_folder(place) {
            true => Some(place.clone()),
            false => place.parent(),
        };
        while let Some(around) = folder {
            folder = around.parent();
            let Some(bytes) = self.read_folder_file(&around).await? else {
                continue;
            };
            let mut templates = FolderSettings::read(&bytes).templates;
            match templates.remove(document_type.as_str()) {
                Some(FolderTemplate::File(path)) => {
                    let fits = self.index.kind(&path) == Some(NodeKind::Note)
                        && self.types.document_type(&path) == Some(document_type);
                    return Ok(fits.then_some(path));
                }
                Some(FolderTemplate::None) => return Ok(None),
                None => {}
            }
        }
        Ok(None)
    }

    async fn read_folder_file(&self, folder: &VaultPath) -> Result<Option<Vec<u8>>> {
        let file = folder.join(FOLDER_FILE)?;
        if self.ignore.is_ignored(&file) {
            return Ok(None);
        }
        self.storage.read(&file).await
    }

    /// Makes in the settings of `folder` the changes that `changes` gives for
    /// what they are now. Gives the file as it was, if it was written.
    async fn write_folder_file(
        &mut self,
        folder: &VaultPath,
        changes: impl FnOnce(&FolderSettings) -> FolderChanges,
    ) -> Result<Option<Vec<u8>>> {
        let file = folder.join(FOLDER_FILE)?;
        let known = self.storage.read(&file).await?;
        let before = known.as_deref().unwrap_or(b"{}\n");
        let text = text_of(before);
        let changes = changes(&FolderSettings::read(before));
        let after = changes
            .apply(&text)
            .map_err(|error| unreadable(&file, &error.to_string()))?;
        if after.as_deref() == Some(&*text) {
            return Ok(None);
        }
        match after {
            Some(after) => {
                let bytes = bytes_of(&after, is_marked(before));
                self.storage.write(&file, &bytes).await?;
                self.index_file(&file, &bytes);
            }
            None if known.is_some() => {
                self.storage.delete(&file).await?;
                self.index.remove(&file);
            }
            None => {}
        }
        Ok(known)
    }

    /// Has the settings of every folder name what is at `from` as it is about
    /// to be at `to`, or in the trash without one. Gives the files written, for
    /// [`Vault::restored`].
    /// When one cannot be written, none is.
    pub(super) async fn follow_in_folders(
        &mut self,
        from: &VaultPath,
        to: Option<&VaultPath>,
    ) -> Result<Written> {
        let nothing = FolderChanges::default();
        let inside = to.and_then(|to| self.folder_noted_by(from, to));
        let inside = inside.as_ref();
        let folders = self.index.folders().iter();
        let naming: Vec<VaultPath> = folders
            .filter(|(folder, settings)| settings.following(folder, from, to, inside) != nothing)
            .map(|(folder, _)| folder.clone())
            .collect();
        let mut written = Written::new();
        for folder in naming {
            let file = folder.join(FOLDER_FILE)?;
            let changes = |now: &FolderSettings| now.following(&folder, from, to, inside);
            match self.write_folder_file(&folder, changes).await {
                Ok(before) => written.extend(before.map(|before| (file, before))),
                Err(error) => return Err(self.restored(written, error).await),
            }
        }
        Ok(written)
    }

    /// Puts back `files`, after `error`: that, and what could not be put back.
    pub(super) async fn restored(&mut self, files: Written, error: Error) -> Error {
        let mut left = Vec::new();
        for (file, bytes) in files {
            match self.storage.write(&file, &bytes).await {
                Ok(()) => self.index_file(&file, &bytes),
                Err(_) => left.push(file.to_string()),
            }
        }
        match left.is_empty() {
            true => error,
            false => Error::Storage(format!(
                "{error}; {} could not be put back as it was",
                left.join(", ")
            )),
        }
    }
}

impl<S> Vault<S> {
    /// The folder note of `folder`: the one chosen, or else the note with its
    /// name (`X/X.typ` for folder `X`), when it has one.
    pub fn folder_note(&self, folder: &VaultPath) -> Option<VaultPath> {
        self.chosen_folder_note(folder)
            .or_else(|| self.note_named_as(folder))
    }

    /// The folder note that the settings of `folder` name, if it is there.
    pub(super) fn chosen_folder_note(&self, folder: &VaultPath) -> Option<VaultPath> {
        tree::chosen_note_of(folder, self.index.folders(), |note| self.is_note_at(note))
    }

    /// The note inside `folder` with its name.
    pub(super) fn note_named_as(&self, folder: &VaultPath) -> Option<VaultPath> {
        if self.index.kind(folder) != Some(NodeKind::Folder) {
            return None;
        }
        tree::note_named_as(folder, &self.types, |note| self.is_note_at(note))
    }

    /// The folder next to the note at `from` that has its name, if the note is to
    /// be its folder note at `to`.
    fn folder_noted_by(&self, from: &VaultPath, to: &VaultPath) -> Option<VaultPath> {
        let folder = to.parent()?;
        let is_note_of_it = self.is_note_at(from)
            && folder.parent() == from.parent()
            && to.name() == from.name()
            && self.types.note_name(from) == Some(folder.name())
            && self.folder_note(&folder).is_none();
        is_note_of_it.then_some(folder)
    }

    fn is_note_at(&self, path: &VaultPath) -> bool {
        self.index.kind(path) == Some(NodeKind::Note)
    }

    /// Whether the note at `path` is its folder's folder note.
    pub(super) fn is_folder_note(&self, path: &VaultPath) -> bool {
        let note = path.parent().and_then(|folder| self.folder_note(&folder));
        note.as_ref() == Some(path)
    }

    /// Whether the note at `path` is its folder's folder note for having its
    /// name, so that the two are renamed and moved together (ADR-0022). One that
    /// was chosen is on its own.
    pub(super) fn goes_with_folder(&self, path: &VaultPath) -> bool {
        self.is_folder_note(path)
            && path
                .parent()
                .is_some_and(|folder| self.chosen_folder_note(&folder).is_none())
    }
}
