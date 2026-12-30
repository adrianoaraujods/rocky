//! Ignore patterns: `.rocky/` and `.git/` always, plus the globs listed under
//! `ignore` in the workspace settings (`.rocky/settings.json`).

use glob::{MatchOptions, Pattern};

use crate::VaultPath;

/// Folders that are never part of a vault's tree or index, at any depth.
const ALWAYS_IGNORED: [&str; 2] = [".rocky", ".git"];

const OPTIONS: MatchOptions = MatchOptions {
    case_sensitive: true,
    require_literal_separator: true,
    require_literal_leading_dot: false,
};

/// One ignore pattern. Like `.gitignore`, a pattern without a `/` (other
/// than a trailing one) matches a file or folder name at any depth
/// (`build`, `*.log`); one with a `/` matches a path from the vault root
/// (`Archive/2019`, `/drafts`). A trailing `/` is accepted and ignored.
struct Rule {
    pattern: Pattern,
    anchored: bool,
}

#[derive(Default)]
pub(crate) struct IgnoreRules {
    rules: Vec<Rule>,
}

impl IgnoreRules {
    /// The rules for the ignore patterns in the workspace settings. Patterns
    /// that are not valid globs are skipped: a vault always opens.
    pub(crate) fn new(patterns: &[String]) -> Self {
        let rules = patterns
            .iter()
            .filter_map(|pattern| {
                let trimmed = pattern.trim().trim_end_matches('/');
                let anchored = trimmed.contains('/');
                let trimmed = trimmed.trim_start_matches('/');
                if trimmed.is_empty() {
                    return None;
                }
                Some(Rule {
                    pattern: Pattern::new(trimmed).ok()?,
                    anchored,
                })
            })
            .collect();
        Self { rules }
    }

    /// Whether `path`, or a folder above it, is ignored.
    pub(crate) fn is_ignored(&self, path: &VaultPath) -> bool {
        std::iter::successors(Some(path.clone()), VaultPath::parent)
            .any(|path| self.ignores_entry(&path))
    }

    /// Whether `path` itself is ignored, where the folder it is in is not.
    pub(crate) fn ignores_entry(&self, path: &VaultPath) -> bool {
        let name = path.name();
        if path.is_root() {
            return false;
        }
        ALWAYS_IGNORED.contains(&name)
            || self.rules.iter().any(|rule| {
                let subject = if rule.anchored { path.as_str() } else { name };
                rule.pattern.matches_with(subject, OPTIONS)
            })
    }
}
