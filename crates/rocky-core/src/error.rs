use std::fmt;

use crate::{NameProblem, VaultPath};

/// Why a vault or storage operation failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// The text is not a valid vault path (see [`VaultPath::new`]).
    InvalidPath(String),
    /// Nothing exists at this path, or the vault ignores it.
    NotFound(VaultPath),
    /// The path exists but is not a note (a `.typ` file).
    NotANote(VaultPath),
    /// Properties that cannot be written into a note; the message says why.
    InvalidProperties(String),
    /// The storage backend failed; the message is the backend's.
    Storage(String),
    /// `name` can't be used for a note or a folder.
    InvalidName { name: String, problem: NameProblem },
    /// Something already exists at this path.
    AlreadyExists(VaultPath),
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
        }
    }
}

impl std::error::Error for Error {}
