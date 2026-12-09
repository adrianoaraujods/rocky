//! `rocky-core` for the web (ADR-0016): a [`Vault`] class for a Web Worker,
//! over any storage backend written in JS (`StorageBackend`), such as OPFS or
//! a folder picked with the File System Access API (ADR-0019).
//!
//! Errors reach JS as `Error`s whose `name` is the `rocky_core::Error`
//! variant (`NotFound`, `NotANote`, `InvalidPath`, `Storage`, `InvalidName`,
//! `AlreadyExists`).

mod storage;

use std::cell::RefCell;
use std::rc::Rc;

use js_sys::Promise;
use rocky_core::VaultPath;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;

pub use storage::{JsBackend, JsStorage};

#[wasm_bindgen(typescript_custom_section)]
const TREE_NODE: &str = r#"
/** One node of the vault's tree: a folder, a note or another file. */
export interface TreeNode {
  /** The file or folder name, with its extension; empty for the root. */
  name: string
  /** Vault-relative, `/`-separated; empty for the root. */
  path: string
  kind: "folder" | "note" | "file"
  /**
   * Why the name of this note or folder breaks the note-name rules (it was
   * made outside Rocky); absent when the name is fine.
   */
  nameProblem?: string
  /** Folders first, then files, each by name ignoring case. */
  children: TreeNode[]
}
"#;

/// An open vault. Calls must not overlap: await each one before the next
/// (the worker queues them). An overlapping call fails with `Busy`.
#[wasm_bindgen]
pub struct Vault {
    inner: Rc<RefCell<rocky_core::Vault<JsStorage>>>,
}

// A call holds its borrow across the storage awaits on purpose: the borrow
// is taken with `try_borrow*`, so an overlapping call fails with `Busy`
// instead of panicking.
#[allow(clippy::await_holding_refcell_ref)]
#[wasm_bindgen]
impl Vault {
    /// Opens the vault kept in `backend` and builds its index.
    pub async fn open(backend: JsBackend) -> Result<Vault, JsValue> {
        let vault = rocky_core::Vault::open(JsStorage::new(backend))
            .await
            .map_err(to_js)?;
        Ok(Self {
            inner: Rc::new(RefCell::new(vault)),
        })
    }

    /// The vault's folder tree, rooted at the vault root.
    #[wasm_bindgen(unchecked_return_type = "TreeNode")]
    pub fn tree(&self) -> Result<JsValue, JsValue> {
        let vault = self.inner.try_borrow().map_err(|_| busy())?;
        serde_wasm_bindgen::to_value(&vault.tree()).map_err(JsValue::from)
    }

    /// The text of the note at `path`.
    #[wasm_bindgen(js_name = readNote, unchecked_return_type = "Promise<string>")]
    pub fn read_note(&self, path: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let vault = inner.try_borrow().map_err(|_| busy())?;
            vault
                .read_note(&path)
                .await
                .map(JsValue::from)
                .map_err(to_js)
        })
    }

    /// Saves `text` as the note at `path`, creating it when needed.
    #[wasm_bindgen(js_name = writeNote, unchecked_return_type = "Promise<void>")]
    pub fn write_note(&self, path: String, text: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            vault.write_note(&path, &text).await.map_err(to_js)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// Creates an empty note named `name` (without `.typ`) in `folder`;
    /// resolves to its path.
    #[wasm_bindgen(js_name = createNote, unchecked_return_type = "Promise<string>")]
    pub fn create_note(&self, folder: String, name: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let path = vault.create_note(&folder, &name).await.map_err(to_js)?;
            Ok(JsValue::from(path.as_str()))
        })
    }

    /// Creates an empty folder named `name` in `folder`; resolves to its
    /// path.
    #[wasm_bindgen(js_name = createFolder, unchecked_return_type = "Promise<string>")]
    pub fn create_folder(&self, folder: String, name: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let folder = VaultPath::new(&folder).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let path = vault.create_folder(&folder, &name).await.map_err(to_js)?;
            Ok(JsValue::from(path.as_str()))
        })
    }

    /// Renames the note or folder at `path` to `name` (a note name, without
    /// `.typ`, for a note); resolves to its new path.
    #[wasm_bindgen(unchecked_return_type = "Promise<string>")]
    pub fn rename(&self, path: String, name: String) -> Promise {
        let inner = Rc::clone(&self.inner);
        future_to_promise(async move {
            let path = VaultPath::new(&path).map_err(to_js)?;
            let mut vault = inner.try_borrow_mut().map_err(|_| busy())?;
            let renamed = vault.rename(&path, &name).await.map_err(to_js)?;
            Ok(JsValue::from(renamed.as_str()))
        })
    }
}

fn to_js(error: rocky_core::Error) -> JsValue {
    let name = match &error {
        rocky_core::Error::InvalidPath(_) => "InvalidPath",
        rocky_core::Error::NotFound(_) => "NotFound",
        rocky_core::Error::NotANote(_) => "NotANote",
        rocky_core::Error::Storage(_) => "Storage",
        rocky_core::Error::InvalidName { .. } => "InvalidName",
        rocky_core::Error::AlreadyExists(_) => "AlreadyExists",
    };
    named_error(name, &error.to_string())
}

fn busy() -> JsValue {
    named_error("Busy", "another call to this vault is still running")
}

fn named_error(name: &str, message: &str) -> JsValue {
    let error = js_sys::Error::new(message);
    error.set_name(name);
    error.into()
}
