//! Ignore patterns: `.rocky/` and `.git/` always, plus the globs listed under
//! `ignore` in the workspace settings (`.rocky/settings.json`).

use glob::{MatchOptions, Pattern};
use serde::Deserialize;

use crate::{Result, Storage, VaultPath};

const SETTINGS: &str = ".rocky/settings.json";

/// Folders that are never part of a vault's tree or index, at any depth.
const ALWAYS_IGNORED: [&str; 2] = [".rocky", ".git"];

const OPTIONS: MatchOptions = MatchOptions {
    case_sensitive: true,
    require_literal_separator: true,
    require_literal_leading_dot: false,
};

#[derive(Debug, Default, Deserialize)]
struct Settings {
    #[serde(default)]
    ignore: Vec<String>,
}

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
    /// Reads the vault's ignore patterns. Missing or unreadable settings, and
    /// patterns that are not valid globs, are skipped: a vault always opens.
    pub(crate) async fn load<S: Storage>(storage: &S) -> Result<Self> {
        let settings = match storage.read(&VaultPath::new(SETTINGS)?).await? {
            Some(bytes) => serde_json::from_slice::<Settings>(&bytes).unwrap_or_default(),
            None => Settings::default(),
        };
        let rules = settings
            .ignore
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
        Ok(Self { rules })
    }

    /// Whether `path`, or a folder above it, is ignored.
    pub(crate) fn is_ignored(&self, path: &VaultPath) -> bool {
        if path
            .segments()
            .any(|segment| ALWAYS_IGNORED.contains(&segment))
        {
            return true;
        }
        let mut current = Some(path.clone());
        while let Some(item) = current.filter(|item| !item.is_root()) {
            if self.rules.iter().any(|rule| {
                let subject = if rule.anchored {
                    item.as_str()
                } else {
                    item.name()
                };
                rule.pattern.matches_with(subject, OPTIONS)
            }) {
                return true;
            }
            current = item.parent();
        }
        false
    }
}
