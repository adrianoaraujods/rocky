//! Device-folder vaults on Android (issue #53): the system's folder picker
//! (SAF), as a native filesystem path.
//!
//! The webview never touches the picker. Rust invokes the plugin's Kotlin
//! `pickFolder` command, which opens the document-tree picker, takes the
//! persistable URI grant, and resolves the chosen tree to a real path under
//! `/storage` — the same kind of path the desktop dialog returns, so
//! `FolderStorage`, autosave and recent vaults work unchanged.
//!
//! The URI grant alone is not enough on Android 11+ (scoped storage): the app
//! can only read files it created itself through it, so `.typ` notes written
//! elsewhere stay invisible to `std::fs`. The picker therefore first asks for
//! "All files access" (`ensureAllFilesAccess`), and a refusal surfaces as
//! [PickError::PermissionDenied] (ADR-0019, "native filesystem access").

use serde::Deserialize;
#[cfg(target_os = "android")]
use tauri::Manager as _;
use tauri::{AppHandle, Runtime, plugin::TauriPlugin};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "rocky.folderpicker";

/// The picker's handle, kept as managed state on Android, where the plugin
/// was registered.
#[cfg(target_os = "android")]
#[derive(Clone)]
struct FolderPicker<R: Runtime>(tauri::plugin::PluginHandle<R>);

/// The picker's answer, in the shape its Kotlin side resolves: `canceled`
/// when the user backed out, `path` for the folder they chose.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PickResponse {
    #[serde(default)]
    canceled: bool,
    path: Option<String>,
}

/// Initializes the plugin. On Android it registers the Kotlin picker and
/// stores its handle; on other platforms it registers nothing and does
/// nothing (the desktop shell uses `tauri-plugin-dialog` instead).
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("rocky-folder-picker")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            {
                let handle =
                    api.register_android_plugin(PLUGIN_IDENTIFIER, "FolderPickerPlugin")?;
                app.manage(FolderPicker(handle));
            }
            #[cfg(not(target_os = "android"))]
            let _ = (app, api);
            Ok(())
        })
        .build()
}

/// Why the picker did not hand over a folder: either the picker answered and
/// the folder cannot be a vault (a cloud folder, a provider that grants no
/// persistent access), the user did not grant the access the folder needs, or
/// the call never reached the picker at all.
#[derive(Debug)]
pub enum PickError {
    /// The picker answered, but the folder is not usable as a vault. The
    /// message says why, in words for the user.
    Unusable(String),
    /// The user did not grant all-files access (Android 11+ scoped storage),
    /// so the folder cannot back a vault. The message says why, in words for
    /// the user; the shell maps this to the client's `PermissionDenied` code.
    PermissionDenied(String),
    /// The call never reached the picker, or its answer could not be read.
    Unavailable(String),
}

impl std::fmt::Display for PickError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PickError::Unusable(message)
            | PickError::PermissionDenied(message)
            | PickError::Unavailable(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for PickError {}

#[cfg(target_os = "android")]
impl From<tauri::plugin::mobile::PluginInvokeError> for PickError {
    fn from(error: tauri::plugin::mobile::PluginInvokeError) -> Self {
        use tauri::plugin::mobile::PluginInvokeError as E;
        match error {
            // Kotlin rejected: it answered, and the folder is not usable.
            E::InvokeRejected(rejected) => PickError::Unusable(rejected.to_string()),
            other => PickError::Unavailable(other.to_string()),
        }
    }
}

/// Asks the user for a folder with the system picker; `Ok(None)` when they
/// cancel. This blocks until the picker is answered, so call it where that
/// is allowed — the shell calls it through `tauri::async_runtime::
/// spawn_blocking`.
pub fn pick_folder<R: Runtime>(app: &AppHandle<R>) -> Result<Option<String>, PickError> {
    #[cfg(target_os = "android")]
    {
        let picker = app.state::<FolderPicker<R>>();
        // Android 11+ scoped storage: without "All files access" the app can
        // only read files it created itself, so the picked path could not back
        // a vault. The Kotlin side asks for the grant first and only opens the
        // picker once it is on; a refusal is a permission denial, not an
        // unusable answer, so it maps separately from the `From` impl below.
        picker
            .0
            .run_mobile_plugin::<serde_json::Value>("ensureAllFilesAccess", ())
            .map_err(|error| match error {
                tauri::plugin::mobile::PluginInvokeError::InvokeRejected(rejected) => {
                    PickError::PermissionDenied(rejected.to_string())
                }
                other => PickError::Unavailable(other.to_string()),
            })?;
        let answer = picker
            .0
            .run_mobile_plugin::<serde_json::Value>("pickFolder", ())?;
        chosen_path(answer)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err(PickError::Unavailable(
            "the folder picker is not available on this platform".into(),
        ))
    }
}

/// The picker's answer, as pure logic: `Ok(None)` when the user cancelled,
/// `Ok(Some(path))` for the folder they chose, `Err` when the answer is not
/// one of those. Host-testable: no Android, no Tauri.
pub fn chosen_path(answer: serde_json::Value) -> Result<Option<String>, PickError> {
    let response: PickResponse = serde_json::from_value(answer)
        .map_err(|error| PickError::Unavailable(error.to_string()))?;
    if response.canceled {
        return Ok(None);
    }
    match response.path {
        Some(path) if !path.trim().is_empty() => Ok(Some(path)),
        _ => Err(PickError::Unavailable(
            "the folder picker returned no folder".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::chosen_path;
    use crate::PickError;

    #[test]
    fn a_cancel_is_no_vault_not_a_failure() {
        assert_eq!(chosen_path(json!({"canceled": true})).unwrap(), None);
    }

    #[test]
    fn a_cancel_wins_over_a_path() {
        // The Kotlin side never sends both; if it ever did, a cancel is the
        // safer reading.
        assert_eq!(
            chosen_path(json!({"canceled": true, "path": "/storage/emulated/0"})).unwrap(),
            None
        );
    }

    #[test]
    fn the_chosen_path_comes_back_as_is() {
        let answer = json!({"path": "/storage/emulated/0/Documents/notes"});
        assert_eq!(
            chosen_path(answer).unwrap().as_deref(),
            Some("/storage/emulated/0/Documents/notes")
        );
    }

    #[test]
    fn an_answer_without_a_path_is_a_failure() {
        assert!(matches!(
            chosen_path(json!({})),
            Err(PickError::Unavailable(_))
        ));
    }

    #[test]
    fn a_blank_path_is_a_failure() {
        assert!(matches!(
            chosen_path(json!({"path": "  "})),
            Err(PickError::Unavailable(_))
        ));
    }

    #[test]
    fn a_malformed_answer_is_a_failure() {
        assert!(matches!(
            chosen_path(json!("not an object")),
            Err(PickError::Unavailable(_))
        ));
    }

    #[test]
    fn a_permission_refusal_carries_its_message_to_the_user() {
        // The Kotlin side rejects with words for the user; the shell maps this
        // variant to the client's `PermissionDenied` code (apps/tauri
        // vault.rs), so the message must survive untouched.
        let error = PickError::PermissionDenied("Allow \"All files access\"".into());
        assert_eq!(error.to_string(), "Allow \"All files access\"");
    }
}
