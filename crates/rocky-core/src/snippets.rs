//! User CSS snippets, kept with the vault in `.rocky/snippets/` (issue #72).
//! They are user configuration, not part of the vault index: `.rocky/` stays
//! out of the tree and note index.

use crate::{EntryKind, Error, Result, Storage, VaultPath};

pub(crate) const SNIPPETS_PATH: &str = ".rocky/snippets";

/// One user-written CSS file from the vault's `.rocky/snippets/` folder.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Snippet {
    /// The CSS file's name, such as `wide.css`.
    pub name: String,
    /// The file's CSS, as written.
    pub css: String,
}

/// Reads every top-level `.css` file in `.rocky/snippets/`, sorted by name.
pub(crate) async fn list<S: Storage + ?Sized>(storage: &S) -> Result<Vec<Snippet>> {
    let folder = VaultPath::new(SNIPPETS_PATH)?;
    let mut entries = match storage.list(&folder).await {
        Ok(entries) => entries,
        Err(Error::NotFound(_)) => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    let mut snippets = Vec::new();
    for entry in entries {
        if entry.kind != EntryKind::File || !entry.name.ends_with(".css") {
            continue;
        }
        let path = folder.join(&entry.name)?;
        let Some(bytes) = storage.read(&path).await? else {
            continue;
        };
        let css = String::from_utf8(bytes)
            .map_err(|_| Error::Storage(format!("\"{path}\" is not UTF-8 CSS")))?;
        snippets.push(Snippet {
            name: entry.name,
            css,
        });
    }
    Ok(snippets)
}
