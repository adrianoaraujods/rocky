use std::fmt;

/// Why a name can't be used for a note or a folder (the note-name rules in
/// the glossary).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NameProblem {
    /// The name is empty or only whitespace.
    Empty,
    /// The name is `.` or `..`.
    Dots,
    /// The name contains a character a name may not: `/`, `#`, or one
    /// Windows forbids (`\ : * ? " < > |`).
    Forbidden(char),
}

const WINDOWS_FORBIDDEN: [char; 8] = ['\\', ':', '*', '?', '"', '<', '>', '|'];

impl NameProblem {
    /// What is wrong with `name` as a note or folder name, if anything.
    pub fn of(name: &str) -> Option<Self> {
        if name.trim().is_empty() {
            return Some(Self::Empty);
        }
        if matches!(name, "." | "..") {
            return Some(Self::Dots);
        }
        name.chars()
            .find(|c| *c == '/' || *c == '#' || WINDOWS_FORBIDDEN.contains(c))
            .map(Self::Forbidden)
    }
}

impl fmt::Display for NameProblem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => f.write_str("a name can't be empty"),
            Self::Dots => f.write_str("\".\" and \"..\" are reserved"),
            Self::Forbidden('/') => f.write_str("\"/\" separates folders"),
            Self::Forbidden('#') => f.write_str("\"#\" separates a heading in a link"),
            Self::Forbidden(c) => write!(f, "Windows doesn't allow \"{c}\" in file names"),
        }
    }
}
