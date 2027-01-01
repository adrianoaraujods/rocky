use std::borrow::Borrow;
use std::fmt;

use serde::{Deserialize, Serialize};

use crate::{DocumentTypes, Error, Result};

/// A file or folder inside a vault: `/`-separated and relative to the vault
/// root, which is the empty path. It never has a leading or trailing slash,
/// empty segments, `.` or `..`, or a backslash, so it can never point
/// outside the vault.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct VaultPath(String);

impl VaultPath {
    /// The vault root.
    pub const ROOT: Self = Self(String::new());

    /// Parses `path`. A leading `/` is accepted and dropped (vault-root form).
    pub fn new(path: &str) -> Result<Self> {
        let trimmed = path.strip_prefix('/').unwrap_or(path);
        if trimmed.is_empty() {
            return Ok(Self::ROOT);
        }
        let valid = !trimmed.contains('\\')
            && trimmed
                .split('/')
                .all(|segment| !matches!(segment, "" | "." | ".."));
        if valid {
            Ok(Self(trimmed.to_owned()))
        } else {
            Err(Error::InvalidPath(path.to_owned()))
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_root(&self) -> bool {
        self.0.is_empty()
    }

    /// The last segment: the file or folder name (empty for the root).
    pub fn name(&self) -> &str {
        self.0.rsplit('/').next().unwrap_or_default()
    }

    /// The folder holding this path, or `None` for the root.
    pub fn parent(&self) -> Option<Self> {
        if self.is_root() {
            return None;
        }
        Some(match self.0.rsplit_once('/') {
            Some((parent, _)) => Self(parent.to_owned()),
            None => Self::ROOT,
        })
    }

    /// `name` inside this folder. `name` must be a single segment.
    pub fn join(&self, name: &str) -> Result<Self> {
        if name.contains('/') {
            return Err(Error::InvalidPath(name.to_owned()));
        }
        if self.is_root() {
            Self::new(name)
        } else {
            Self::new(&format!("{}/{name}", self.0))
        }
        .and_then(|path| {
            if path.is_root() {
                Err(Error::InvalidPath(name.to_owned()))
            } else {
                Ok(path)
            }
        })
    }

    /// The path's segments, outermost first (none for the root).
    pub fn segments(&self) -> impl Iterator<Item = &str> {
        self.0.split('/').filter(|segment| !segment.is_empty())
    }

    /// Whether this is a hidden file: its name starts with a dot, or that of a
    /// folder it is in does.
    pub fn is_hidden(&self) -> bool {
        self.segments().any(|segment| segment.starts_with('.'))
    }

    /// Whether `self` is `other` or inside it.
    pub fn starts_with(&self, other: &Self) -> bool {
        other.is_root()
            || self.0 == other.0
            || (self.0.starts_with(&other.0) && self.0.as_bytes().get(other.0.len()) == Some(&b'/'))
    }

    /// Whether this path matches a built-in note document type. A vault with
    /// a custom [`DocumentTypes`] lookup uses that lookup instead.
    pub fn is_note(&self) -> bool {
        DocumentTypes::default().is_note(self)
    }
}

/// Paths are ordered and hashed as their text, so a map of them can be asked
/// for a text that is no path, such as where a folder's content begins.
impl Borrow<str> for VaultPath {
    fn borrow(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for VaultPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl TryFrom<String> for VaultPath {
    type Error = Error;

    fn try_from(path: String) -> Result<Self> {
        Self::new(&path)
    }
}

impl From<VaultPath> for String {
    fn from(path: VaultPath) -> Self {
        path.0
    }
}
