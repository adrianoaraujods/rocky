use std::fmt;

use crate::{NameProblem, VaultPath};

/// Why a vault or storage operation failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// The text is not a valid vault path (see [`VaultPath::new`]).
    InvalidPath(String),
    /// Nothing exists at this path, or the vault ignores it.
    NotFound(VaultPath),
    /// The path exists but its document type is not a note type.
    NotANote(VaultPath),
    /// Properties that cannot be written into a note; the message says why.
    InvalidProperties(String),
    /// The storage backend failed; the message is the backend's.
    Storage(String),
    /// `name` can't be used for a note or a folder.
    InvalidName { name: String, problem: NameProblem },
    /// Something already exists at this path.
    AlreadyExists(VaultPath),
    /// Another note already has the note name `name`, and the workspace
    /// settings block duplicate note names.
    DuplicateName { name: String, existing: VaultPath },
    /// The document type is not a note type this vault has on (a plugin that
    /// is off, or a type that is no note type); the message is its id.
    UnknownNoteType(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidPath(path) => write!(f, "\"{path}\" is not a valid vault path"),
            Self::NotFound(path) => write!(f, "\"{path}\" was not found in the vault"),
            Self::NotANote(path) => write!(f, "\"{path}\" is not a note"),
            Self::InvalidProperties(message) => write!(f, "invalid properties: {message}"),
            Self::Storage(message) => write!(f, "storage error: {message}"),
            Self::InvalidName { name, problem } => {
                write!(f, "\"{name}\" can't be used as a name: {problem}")
            }
            Self::AlreadyExists(path) => write!(f, "\"{path}\" already exists"),
            Self::DuplicateName { name, existing } => write!(
                f,
                "\"{name}\" is already the name of \"{existing}\"; this vault's settings require note names to be unique"
            ),
            Self::UnknownNoteType(id) => write!(f, "\"{id}\" is not a note type this vault has on"),
        }
    }
}

impl std::error::Error for Error {}
