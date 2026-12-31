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
    /// Not one word, to add to the user's own.
    InvalidWord(String),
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
    /// No file can be made from this template; the message says where in it
    /// the problem is, and what it is.
    InvalidTemplate {
        template: VaultPath,
        problem: String,
    },
    /// A rename or move is done, but `links` links that should follow it,
    /// in `notes`, still have their old target.
    LinksNotUpdated {
        links: usize,
        notes: Vec<VaultPath>,
        /// The first note's error, when one could not be read or written.
        cause: Option<String>,
    },
}

/// The notes an error names before it only counts them.
const NOTES_SHOWN: usize = 5;

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidPath(path) => write!(f, "\"{path}\" is not a valid vault path"),
            Self::NotFound(path) => write!(f, "\"{path}\" was not found in the vault"),
            Self::NotANote(path) => write!(f, "\"{path}\" is not a note"),
            Self::InvalidProperties(message) => write!(f, "invalid properties: {message}"),
            Self::InvalidWord(word) => write!(f, "\"{word}\" is not one word"),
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
            Self::InvalidTemplate { template, problem } => {
                write!(f, "\"{template}\" can't be filled in: {problem}")
            }
            Self::LinksNotUpdated {
                links,
                notes,
                cause,
            } => {
                let these = if *links == 1 {
                    "link still points"
                } else {
                    "links still point"
                };
                write!(f, "{links} {these} at the old name or place, in ")?;
                for (at, note) in notes.iter().take(NOTES_SHOWN).enumerate() {
                    let separator = if at == 0 { "" } else { ", " };
                    write!(f, "{separator}\"{note}\"")?;
                }
                match notes.len().saturating_sub(NOTES_SHOWN) {
                    0 => {}
                    more => write!(f, " and {more} more")?,
                }
                match cause {
                    Some(cause) => write!(f, ": {cause}"),
                    None => Ok(()),
                }
            }
        }
    }
}

impl std::error::Error for Error {}
