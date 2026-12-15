//! The vault's window layout (ADR-0028): which zones, panels and tabs were
//! open, kept in `.rocky/layout.json`. The file is the app's: the core keeps
//! its text as written and never reads it, so the layout can grow without a
//! core change. It is separate from `settings.json`, so moving a tab never
//! rewrites the user's configuration.

use crate::{Error, Result, Storage, VaultPath};

/// Where the layout lives in a vault.
pub(crate) const LAYOUT_PATH: &str = ".rocky/layout.json";

/// The layout file's text, or `None` for a vault that has none yet.
pub(crate) async fn read<S: Storage + ?Sized>(storage: &S) -> Result<Option<String>> {
    let path = VaultPath::new(LAYOUT_PATH)?;
    let Some(bytes) = storage.read(&path).await? else {
        return Ok(None);
    };
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| Error::Storage(format!("\"{path}\" is not UTF-8 text")))
}

/// Replaces the layout file's text.
pub(crate) async fn write<S: Storage + ?Sized>(storage: &S, text: &str) -> Result<()> {
    storage
        .write(&VaultPath::new(LAYOUT_PATH)?, text.as_bytes())
        .await
}
