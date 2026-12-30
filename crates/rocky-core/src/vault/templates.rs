//! Making files from templates, the files in the vault's templates folder.

use super::*;
use crate::template::{self, TemplateValues};

impl<S: Storage> Vault<S> {
    /// Creates a file called `name` in `folder` from the file `template`, and
    /// returns its path. It has the template's type, and what the template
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
    ) -> Result<VaultPath> {
        match self.index.kind(template) {
            Some(NodeKind::Note | NodeKind::File) => {}
            Some(NodeKind::Folder) => {
                return Err(Error::Storage(format!("\"{template}\" is a folder")));
            }
            None => return Err(Error::NotFound(template.clone())),
        }
        let is_note = self.types.is_note(template);
        let extension = match self.types.extension(template) {
            Some(extension) if is_note => extension,
            _ => split_extension(template.name()).1,
        };
        let path = self.new_child(folder, name, extension).await?;
        if is_note {
            self.check_unique(name, None)?;
        }
        if !template::has_marks(template) {
            self.storage.copy(template, &path).await?;
            self.index_unread(&path).await;
            return Ok(path);
        }
        let bytes = self.storage.read(template).await?;
        let bytes = bytes.ok_or_else(|| Error::NotFound(template.clone()))?;
        let filled = template::fill(template, &bytes, &values.titled(name)).map_err(|problem| {
            Error::InvalidTemplate {
                template: template.clone(),
                problem,
            }
        })?;
        self.storage.write(&path, &filled).await?;
        self.index_file(&path, &filled);
        Ok(path)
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
