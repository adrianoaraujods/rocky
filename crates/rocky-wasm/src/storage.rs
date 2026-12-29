//! A `rocky_core::Storage` backed by a JS object: the one adapter for every
//! storage written in JS (OPFS, the File System Access API).

use js_sys::{Promise, Uint8Array};
use rocky_core::{DirEntry, EntryKind, Error, FileVersion, Result, Stat, Storage, VaultPath};
use serde::Deserialize;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;

#[wasm_bindgen(typescript_custom_section)]
const STORAGE_BACKEND: &str = r#"
/**
 * Where a vault's files live, implemented in JS (ADR-0019). Paths are
 * vault-relative and `/`-separated; the vault root is "".
 */
export interface StorageBackend {
  /** The file's bytes, or null when there is no file at `path`. */
  read(path: string): Promise<Uint8Array | null>
  /** Creates or replaces the file, creating missing folders. */
  write(path: string, bytes: Uint8Array): Promise<void>
  /** Creates the folder and any missing folders above it. */
  createFolder(path: string): Promise<void>
  /** Removes the file or folder (with its contents); nothing there is fine. */
  delete(path: string): Promise<void>
  /**
   * What the folder directly contains, or null when there is no folder. A
   * file's `version` spares the watcher from reading it on every sweep; it is
   * not needed when `versions` is false.
   */
  list(path: string, versions?: boolean): Promise<StorageEntry[] | null>
  /** What is at `path`, or null when nothing is. */
  stat(path: string): Promise<{ kind: "file" | "folder"; size: number; modified?: number } | null>
}

/** One item of a folder listing. */
export interface StorageEntry {
  name: string
  kind: "file" | "folder"
  /** Which version of the file this is, when known without reading it. */
  version?: {
    size: number
    /** Milliseconds since the Unix epoch. */
    modified: number
    /** Whether it has been left alone long enough for a new write to show. */
    settled: boolean
  }
}
"#;

#[wasm_bindgen]
extern "C" {
    /// A JS object implementing `StorageBackend`.
    #[wasm_bindgen(typescript_type = "StorageBackend")]
    pub type JsBackend;

    #[wasm_bindgen(method, catch)]
    fn read(this: &JsBackend, path: &str) -> std::result::Result<Promise, JsValue>;

    #[wasm_bindgen(method, catch)]
    fn write(this: &JsBackend, path: &str, bytes: &[u8]) -> std::result::Result<Promise, JsValue>;

    #[wasm_bindgen(method, catch, js_name = createFolder)]
    fn create_folder(this: &JsBackend, path: &str) -> std::result::Result<Promise, JsValue>;

    #[wasm_bindgen(method, catch)]
    fn delete(this: &JsBackend, path: &str) -> std::result::Result<Promise, JsValue>;

    #[wasm_bindgen(method, catch)]
    fn list(this: &JsBackend, path: &str, versions: bool) -> std::result::Result<Promise, JsValue>;

    #[wasm_bindgen(method, catch)]
    fn stat(this: &JsBackend, path: &str) -> std::result::Result<Promise, JsValue>;
}

/// [`Storage`] over a JS `StorageBackend`.
pub struct JsStorage {
    backend: JsBackend,
}

impl JsStorage {
    pub fn new(backend: JsBackend) -> Self {
        Self { backend }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    File,
    Folder,
}

impl From<Kind> for EntryKind {
    fn from(kind: Kind) -> Self {
        match kind {
            Kind::File => Self::File,
            Kind::Folder => Self::Folder,
        }
    }
}

#[derive(Deserialize)]
struct JsEntry {
    name: String,
    kind: Kind,
    version: Option<JsVersion>,
}

#[derive(Deserialize)]
struct JsVersion {
    size: f64,
    modified: f64,
    settled: bool,
}

#[derive(Deserialize)]
struct JsStat {
    kind: Kind,
    size: f64,
    modified: Option<f64>,
}

/// Awaits the promise a backend method returned (or the error it threw).
async fn settle(call: std::result::Result<Promise, JsValue>) -> Result<JsValue> {
    let promise = call.map_err(storage_error)?;
    JsFuture::from(promise).await.map_err(storage_error)
}

fn storage_error(error: JsValue) -> Error {
    let message = error
        .dyn_ref::<js_sys::Error>()
        .map(|error| String::from(error.message()))
        .or_else(|| error.as_string())
        .unwrap_or_else(|| format!("{error:?}"));
    Error::Storage(message)
}

fn decode<T: for<'de> Deserialize<'de>>(value: JsValue) -> Result<T> {
    serde_wasm_bindgen::from_value(value).map_err(|error| Error::Storage(error.to_string()))
}

impl Storage for JsStorage {
    async fn read(&self, path: &VaultPath) -> Result<Option<Vec<u8>>> {
        let value = settle(self.backend.read(path.as_str())).await?;
        if value.is_null() || value.is_undefined() {
            return Ok(None);
        }
        let bytes = value
            .dyn_into::<Uint8Array>()
            .map_err(|_| Error::Storage(format!("read(\"{path}\") did not give bytes")))?;
        Ok(Some(bytes.to_vec()))
    }

    async fn write(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        settle(self.backend.write(path.as_str(), bytes)).await?;
        Ok(())
    }

    async fn create_folder(&self, path: &VaultPath) -> Result<()> {
        settle(self.backend.create_folder(path.as_str())).await?;
        Ok(())
    }

    async fn delete(&self, path: &VaultPath) -> Result<()> {
        settle(self.backend.delete(path.as_str())).await?;
        Ok(())
    }

    async fn list(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.entries(path, true).await
    }

    async fn list_names(&self, path: &VaultPath) -> Result<Vec<DirEntry>> {
        self.entries(path, false).await
    }

    async fn stat(&self, path: &VaultPath) -> Result<Option<Stat>> {
        let value = settle(self.backend.stat(path.as_str())).await?;
        let stat: Option<JsStat> = decode(value)?;
        Ok(stat.map(|stat| Stat {
            kind: stat.kind.into(),
            size: stat.size as u64,
            modified: stat.modified.map(|modified| modified as u64),
        }))
    }
}

impl JsStorage {
    async fn entries(&self, path: &VaultPath, versions: bool) -> Result<Vec<DirEntry>> {
        let value = settle(self.backend.list(path.as_str(), versions)).await?;
        let entries: Option<Vec<JsEntry>> = decode(value)?;
        let entries = entries.ok_or_else(|| Error::NotFound(path.clone()))?;
        Ok(entries
            .into_iter()
            .map(|entry| DirEntry {
                name: entry.name,
                kind: entry.kind.into(),
                version: entry.version.map(|version| FileVersion {
                    size: version.size as u64,
                    modified: version.modified as u64,
                    // The browser only tells the modification time.
                    changed: 0,
                    settled: version.settled,
                }),
                also_at: Vec::new(),
            })
            .collect())
    }
}
