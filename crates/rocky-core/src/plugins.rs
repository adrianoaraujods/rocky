//! Third-party plugins, kept with the vault in `.rocky/plugins/<id>/`
//! (ADR-0029, issue #91). Like snippets they are user configuration, not part
//! of the vault index. The core only hands over their text; the app validates
//! the manifest and decides what runs. A vault that has not allowed
//! third-party plugins (the `allowThirdPartyPlugins` workspace setting, off by
//! default) lists and reads none, so nothing from a plugin folder reaches the
//! app until then.

use crate::{EntryKind, Error, Result, Storage, VaultPath};

pub(crate) const PLUGINS_PATH: &str = ".rocky/plugins";
const MANIFEST_NAME: &str = "rocky-plugin.json";

/// One folder of the vault's `.rocky/plugins/`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct PluginFolder {
    /// The folder's name, which is the plugin's id.
    pub id: String,
    /// The text of the folder's `rocky-plugin.json`; `None` when the folder
    /// has none (or it is not UTF-8), so the plugins tab can say so.
    pub manifest: Option<String>,
}

/// Every folder of `.rocky/plugins/`, sorted by name.
pub(crate) async fn list<S: Storage + ?Sized>(storage: &S) -> Result<Vec<PluginFolder>> {
    let folder = VaultPath::new(PLUGINS_PATH)?;
    let mut entries = match storage.list(&folder).await {
        Ok(entries) => entries,
        Err(Error::NotFound(_)) => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    let mut plugins = Vec::new();
    for entry in entries {
        if entry.kind != EntryKind::Folder {
            continue;
        }
        let manifest = match folder.join(&entry.name)?.join(MANIFEST_NAME) {
            Ok(path) => storage
                .read(&path)
                .await?
                .and_then(|bytes| String::from_utf8(bytes).ok()),
            Err(_) => None,
        };
        plugins.push(PluginFolder {
            id: entry.name,
            manifest,
        });
    }
    Ok(plugins)
}

/// The text of `path` inside the folder of plugin `id`. `None` when there is
/// no such file. Both must stay inside `.rocky/plugins/<id>/`.
pub(crate) async fn read_file<S: Storage + ?Sized>(
    storage: &S,
    id: &str,
    path: &str,
) -> Result<Option<String>> {
    let folder = VaultPath::new(PLUGINS_PATH)?.join(id)?;
    let relative = VaultPath::new(path)?;
    if relative.is_root() || path.starts_with('/') {
        return Err(Error::InvalidPath(path.to_owned()));
    }
    let file = relative
        .segments()
        .try_fold(folder, |parent, segment| parent.join(segment))?;
    let Some(bytes) = storage.read(&file).await? else {
        return Ok(None);
    };
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| Error::Storage(format!("\"{file}\" is not UTF-8 text")))
}
