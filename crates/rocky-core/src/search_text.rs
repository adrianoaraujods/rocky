//! Opt-in text for non-note files in full-text search (issue #94): a plugin
//! extracts the text of its document type (the PDF plugin, page by page) and
//! hands it to the vault, which keeps it in `.rocky/search-text.json` and
//! searches it with the notes. Text is keyed by the file's content hash, so it
//! follows a moved or copied file and goes stale on its own when the file
//! changes. A vault whose plugins never offer text has no such file.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{Result, Storage, VaultPath};

/// Where the extracted text lives in a vault.
pub(crate) const SEARCH_TEXT_PATH: &str = ".rocky/search-text.json";

/// Each document type's extracted text: its files' pages by content hash.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SearchText {
    /// Document type id → content hash (hex) → the file's pages.
    types: BTreeMap<String, BTreeMap<String, Vec<String>>>,
}

pub(crate) fn hash_key(hash: u64) -> String {
    format!("{hash:016x}")
}

impl SearchText {
    /// The stored text, or none for a vault without any or with an unreadable
    /// file: the text is derived, so it is just extracted again.
    pub(crate) async fn load<S: Storage>(storage: &S) -> Result<Self> {
        let path = VaultPath::new(SEARCH_TEXT_PATH)?;
        Ok(storage
            .read(&path)
            .await?
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default())
    }

    /// Saves the text, or removes the file once nothing is left. Returns the
    /// size of what was written.
    pub(crate) async fn save<S: Storage>(&self, storage: &S) -> Result<usize> {
        let path = VaultPath::new(SEARCH_TEXT_PATH)?;
        if self.types.is_empty() {
            if storage.stat(&path).await?.is_some() {
                storage.delete(&path).await?;
            }
            return Ok(0);
        }
        let bytes = serde_json::to_vec(self).unwrap_or_default();
        storage.write(&path, &bytes).await?;
        Ok(bytes.len())
    }

    /// Whether any text is kept for `document_type`.
    pub(crate) fn has(&self, document_type: &str) -> bool {
        self.types.contains_key(document_type)
    }

    pub(crate) fn pages(&self, document_type: &str, hash: u64) -> Option<&[String]> {
        self.types
            .get(document_type)?
            .get(&hash_key(hash))
            .map(Vec::as_slice)
    }

    pub(crate) fn set(&mut self, document_type: &str, hash: u64, pages: Vec<String>) {
        self.types
            .entry(document_type.to_owned())
            .or_default()
            .insert(hash_key(hash), pages);
    }

    /// Drops one document type's text; whether anything was there.
    pub(crate) fn clear(&mut self, document_type: &str) -> bool {
        self.types.remove(document_type).is_some()
    }

    /// Keeps only the text of the content `live` still names, so the file
    /// does not grow with every edit.
    pub(crate) fn retain(&mut self, live: impl Fn(&str, &str) -> bool) {
        for (document_type, texts) in &mut self.types {
            texts.retain(|hash, _| live(document_type, hash));
        }
        self.types.retain(|_, texts| !texts.is_empty());
    }
}
