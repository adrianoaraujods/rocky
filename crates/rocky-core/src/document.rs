use std::fmt;

use serde::{Deserialize, Serialize};

use crate::VaultPath;
use crate::drawing::EMPTY_DRAWING;

/// The identity of a document type, independent of how a file is shown
/// (ADR-0027). The MVP has only [`DocumentType::typst`]; other values make the
/// lookup testable without adding a plugin registry.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct DocumentType(String);

impl DocumentType {
    /// The built-in Typst note document type.
    pub fn typst() -> Self {
        Self("typst".to_owned())
    }

    /// The Markdown note document type, from the built-in Markdown plugin
    /// (ADR-0031): `.md` files, when the plugin is on.
    pub fn markdown() -> Self {
        Self("markdown".to_owned())
    }

    /// The drawing note document type, from the built-in Excalidraw plugin
    /// (ADR-0038): `.excalidraw` files, when the plugin is on.
    pub fn drawing() -> Self {
        Self("drawing".to_owned())
    }

    /// What a new note of this type holds.
    pub(crate) fn new_note(&self) -> &'static str {
        if *self == Self::drawing() {
            EMPTY_DRAWING
        } else {
            ""
        }
    }

    /// A document type with `id`, for a custom lookup.
    pub fn new(id: impl Into<String>) -> Self {
        Self(id.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for DocumentType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// The document-type lookup used by a vault. Note document types drive the
/// vault's name and hierarchy rules; other types only classify indexed files.
///
/// The default lookup contains Typst and the built-in Image, Code and PDF
/// plugins' types.
/// A custom lookup can register more note types, which keeps the vault rules
/// independent of `.typ` without adding global registration (ADR-0027).
#[derive(Debug, Clone)]
pub struct DocumentTypes {
    notes: Vec<NoteDocumentType>,
    files: Vec<FileDocumentType>,
}

#[derive(Debug, Clone)]
struct NoteDocumentType {
    document_type: DocumentType,
    extension: String,
}

#[derive(Debug, Clone)]
struct FileDocumentType {
    document_type: DocumentType,
    extensions: Vec<String>,
}

impl DocumentTypes {
    /// A lookup whose default new-note type is `document_type` + `extension`.
    /// Extensions include their leading dot, as in `.typ`.
    pub fn new(document_type: DocumentType, extension: impl Into<String>) -> Self {
        Self {
            notes: vec![NoteDocumentType {
                document_type,
                extension: extension.into(),
            }],
            files: Vec::new(),
        }
    }

    /// Registers a non-note document type and the extensions it matches.
    /// Extensions include their leading dot and match ignoring ASCII case.
    pub fn register_file_type<I, S>(&mut self, document_type: DocumentType, extensions: I)
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let extensions = extensions
            .into_iter()
            .map(|extension| extension.into().to_ascii_lowercase())
            .collect();
        if let Some(existing) = self
            .files
            .iter_mut()
            .find(|file| file.document_type == document_type)
        {
            existing.extensions = extensions;
        } else {
            self.files.push(FileDocumentType {
                document_type,
                extensions,
            });
        }
    }

    /// Registers a note document type and its extension. Registering an
    /// already-known type replaces its extension.
    pub fn register_note_type(
        &mut self,
        document_type: DocumentType,
        extension: impl Into<String>,
    ) {
        let extension = extension.into();
        if let Some(existing) = self
            .notes
            .iter_mut()
            .find(|note| note.document_type == document_type)
        {
            existing.extension = extension;
        } else {
            self.notes.push(NoteDocumentType {
                document_type,
                extension,
            });
        }
    }

    /// Forgets a registered note type, so its files are plain files again.
    /// The default note type stays: a vault always has one.
    pub fn unregister_note_type(&mut self, document_type: &DocumentType) {
        let mut index = 0;
        self.notes.retain(|note| {
            index += 1;
            index == 1 || note.document_type != *document_type
        });
    }

    /// Makes a registered note type the default for newly-created notes.
    /// Returns false and changes nothing when the type is not registered.
    pub fn set_default_note_type(&mut self, document_type: &DocumentType) -> bool {
        let Some(index) = self
            .notes
            .iter()
            .position(|note| note.document_type == *document_type)
        else {
            return false;
        };
        self.notes.swap(0, index);
        true
    }

    /// The document type a path matches, or `None` for an unregistered file.
    pub fn document_type(&self, path: &VaultPath) -> Option<&DocumentType> {
        self.lookup(path)
            .map(|note| &note.document_type)
            .or_else(|| {
                let name = path.name().to_ascii_lowercase();
                self.files
                    .iter()
                    .find(|file| {
                        file.extensions.iter().any(|extension| {
                            name.strip_suffix(extension)
                                .is_some_and(|stem| !stem.is_empty())
                        })
                    })
                    .map(|file| &file.document_type)
            })
    }

    pub(crate) fn is_note(&self, path: &VaultPath) -> bool {
        self.lookup(path).is_some()
    }

    /// The extension of the note document type a path matches.
    pub fn extension(&self, path: &VaultPath) -> Option<&str> {
        self.lookup(path).map(|note| note.extension.as_str())
    }

    /// The default type used by note creation.
    pub fn default_note_type(&self) -> &DocumentType {
        &self.notes[0].document_type
    }

    /// The filename without its note extension, or `None` for a non-note.
    /// A file named only `.typ` (or another extension) is not a note.
    pub(crate) fn note_name<'a>(&self, path: &'a VaultPath) -> Option<&'a str> {
        self.split_file_name(path.name()).map(|(name, _)| name)
    }

    /// The whole path without its note extension, or `None` for a non-note.
    pub(crate) fn note_stem<'a>(&self, path: &'a str) -> Option<&'a str> {
        let file_name = path.rsplit('/').next().unwrap_or_default();
        let (_, note) = self.split_file_name(file_name)?;
        Some(&path[..path.len() - note.extension.len()])
    }

    /// The extension of the registered note type `document_type`, if any.
    pub(crate) fn extension_of(&self, document_type: &DocumentType) -> Option<&str> {
        self.notes
            .iter()
            .find(|note| note.document_type == *document_type)
            .map(|note| note.extension.as_str())
    }

    pub(crate) fn default_extension(&self) -> &str {
        &self.notes[0].extension
    }

    pub(crate) fn note_extensions(&self) -> impl Iterator<Item = &str> {
        self.notes.iter().map(|note| note.extension.as_str())
    }

    fn lookup(&self, path: &VaultPath) -> Option<&NoteDocumentType> {
        self.split_file_name(path.name()).map(|(_, note)| note)
    }

    fn split_file_name<'a>(&self, name: &'a str) -> Option<(&'a str, &NoteDocumentType)> {
        self.notes.iter().find_map(|note| {
            let stem = name.strip_suffix(&note.extension)?;
            (!stem.is_empty()).then_some((stem, note))
        })
    }
}

/// The extensions of the built-in Code plugin's document type. The plugin's
/// `rocky-plugin.json` lists the same ones. Markdown and Typst are not here:
/// both are note types.
const CODE_EXTENSIONS: &[&str] = &[
    ".txt", ".log", ".ini", ".cfg", ".conf", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts",
    ".tsx", ".json", ".jsonc", ".json5", ".rs", ".py", ".go", ".java", ".kt", ".kts", ".c", ".h",
    ".cpp", ".cc", ".hpp", ".cs", ".swift", ".rb", ".php", ".lua", ".sh", ".bash", ".zsh", ".fish",
    ".ps1", ".sql", ".html", ".htm", ".css", ".scss", ".less", ".xml", ".yaml", ".yml", ".toml",
    ".vue", ".tex", ".diff", ".patch", ".dart", ".scala", ".r", ".pl",
];

impl Default for DocumentTypes {
    fn default() -> Self {
        let mut types = Self::new(DocumentType::typst(), ".typ");
        types.register_file_type(
            DocumentType::new("image"),
            [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"],
        );
        types.register_file_type(DocumentType::new("code"), CODE_EXTENSIONS.iter().copied());
        types.register_file_type(DocumentType::new("pdf"), [".pdf"]);
        types
    }
}
