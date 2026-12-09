use std::fmt;

use crate::VaultPath;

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
        }
    }
}

impl std::error::Error for Error {}
