//! Making files from templates, the files in the vault's templates folder.

use super::*;
use crate::template::{self, NoteInEditor, TemplateInsertion, TemplateValues};

/// A file made by [`Vault::create_from_template`].
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct MadeFile {
    pub path: VaultPath,
    /// Where a note's template has the cursor, in UTF-16 units of its text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<usize>,
}

/// A note as a template's script is told of it ([`Vault::notes_for_script`]).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ScriptNote {
    pub path: VaultPath,
    /// Its file name without the extension.
    pub name: String,
    /// Its `title` property, else its name.
    pub title: String,
    /// Each once, sorted.
    pub tags: Vec<String>,
}

impl<S: Storage> Vault<S> {
    /// The notes for a template's script (ADR-0042), sorted by path: those that
    /// [`list_notes`](Self::list_notes) has. It reads no files.
    pub fn notes_for_script(&self) -> Vec<ScriptNote> {
        let notes = self.index.notes().iter();
        notes
            .filter(|(path, _)| self.offers(path))
            .map(|(path, note)| {
                let name = self.types.note_name(path).unwrap_or(path.name());
                let tags = note.properties.iter().filter(|one| one.key == "tags");
                let is_filled = |tag: &&String| !self.is_unfilled(path, tag);
                ScriptNote {
                    path: path.clone(),
                    name: name.to_owned(),
                    title: self.title_of(path, note).unwrap_or_else(|| name.to_owned()),
                    tags: tags
                        .flat_map(|tags| tags.values.iter().filter(is_filled).cloned())
                        .collect(),
                }
            })
            .collect()
    }

    /// Creates a file called `name` in `folder` from the file `template`, and
    /// returns its path and where the cursor goes. It has the template's type, and what the template
    /// holds, with each `{{ name }}` in it filled in from `values`: in the text
    /// and the properties of a note, the text of a drawing, the cells of a
    /// spreadsheet. A file of another type is copied as it is.
    ///
    /// It checks the name as [`Vault::create_note`] does, and fails with
    /// [`Error::InvalidTemplate`], having written nothing, when a mark says
    /// something `values` does not have.
    pub async fn create_from_template(
        &mut self,
        template: &VaultPath,
        folder: &VaultPath,
        name: &str,
        values: &TemplateValues,
    ) -> Result<MadeFile> {
        let path = self.new_from_template(template, folder, name).await?;
        if !template::has_marks(template) {
            self.storage.copy(template, &path).await?;
            self.index_unread(&path).await;
            return Ok(MadeFile { path, cursor: None });
        }
        let bytes = self.storage.read(template).await?;
        let bytes = bytes.ok_or_else(|| Error::NotFound(template.clone()))?;
        let filled = template::fill(template, &bytes, &values.titled(name));
        let (filled, cursor) = filled.map_err(|problem| Error::InvalidTemplate {
            template: template.clone(),
            problem,
        })?;
        self.storage.write(&path, &filled).await?;
        self.index_file(&path, &filled);
        Ok(MadeFile { path, cursor })
    }

    /// Fails as [`Vault::create_from_template`] would for the name, or
    /// [`Vault::create_child_note_from`] when `place` is a note. For what is
    /// asked of the user before the file is made.
    pub async fn check_from_template(
        &self,
        template: &VaultPath,
        place: &VaultPath,
        name: &str,
    ) -> Result<()> {
        let folder = match self.folder_inside(place)? {
            FolderInside::There(folder) => folder,
            FolderInside::New(folder) => {
                check_name(name)?;
                let path = folder.join(&format!("{name}{}", self.extension_from(template)))?;
                if path.name() == place.name() || self.storage.stat(&path).await?.is_some() {
                    return Err(Error::AlreadyExists(path));
                }
                return self.check_unique(name, None);
            }
        };
        self.new_from_template(template, &folder, name).await?;
        Ok(())
    }

    /// The path of a new file called `name` in `folder`, of the type of
    /// `template`, all checked.
    async fn new_from_template(
        &self,
        template: &VaultPath,
        folder: &VaultPath,
        name: &str,
    ) -> Result<VaultPath> {
        self.check_template(template)?;
        let extension = self.extension_from(template);
        let path = self.new_child(folder, name, extension).await?;
        if self.types.is_note(template) {
            self.check_unique(name, None)?;
        }
        Ok(path)
    }

    /// The extension of what is made from `template`.
    fn extension_from<'a>(&'a self, template: &'a VaultPath) -> &'a str {
        match self.types.extension(template) {
            Some(extension) if self.types.is_note(template) => extension,
            _ => split_extension(template.name()).1,
        }
    }

    /// What puts the note `template` in the one being edited: its text in place
    /// of the selected text, and its properties merged with the note's. The
    /// note's own values win, lists get the items they do not have, and other
    /// keys go last. `{{ title }}` is the note's title.
    ///
    /// Changes nothing itself. Fails with [`Error::InvalidTemplate`] as
    /// [`Vault::create_from_template`] does, and with
    /// [`Error::InvalidProperties`] when the note's properties cannot take
    /// those of the template.
    pub async fn insert_template(
        &self,
        template: &VaultPath,
        note: &NoteInEditor,
        values: &TemplateValues,
    ) -> Result<TemplateInsertion> {
        self.check_template(template)?;
        let bytes = self.storage.read(template).await?;
        let bytes = bytes.ok_or_else(|| Error::NotFound(template.clone()))?;
        template::insert(template, &bytes, note, values)
    }

    fn check_template(&self, template: &VaultPath) -> Result<()> {
        match self.index.kind(template) {
            Some(NodeKind::Note | NodeKind::File) => Ok(()),
            Some(NodeKind::Folder) => Err(Error::Storage(format!("\"{template}\" is a folder"))),
            None => Err(Error::NotFound(template.clone())),
        }
    }
}

impl<S> Vault<S> {
    /// Whether the file at `path` is a template. It is a file as any other, but
    /// its `{{ }}` are no names yet.
    pub(super) fn is_template(&self, path: &VaultPath) -> bool {
        let inside = self
            .settings
            .templates()
            .and_then(|folder| path.as_str().strip_prefix(folder));
        inside.is_some_and(|rest| rest.starts_with('/'))
    }

    pub(super) fn title_of(&self, path: &VaultPath, note: &NoteIndex) -> Option<String> {
        let title = note.title.clone();
        title.filter(|title| !self.is_unfilled(path, title))
    }

    /// The names the note at `path` can also be found by.
    pub(super) fn aliases_of(&self, path: &VaultPath, note: &NoteIndex) -> Vec<String> {
        let is_name = |alias: &&String| !self.is_unfilled(path, alias);
        note.aliases.iter().filter(is_name).cloned().collect()
    }

    /// Whether `text` is a value that the template at `path` has yet to get.
    pub(super) fn is_unfilled(&self, path: &VaultPath, text: &str) -> bool {
        self.is_template(path) && !template::marks(text).is_empty()
    }
}
