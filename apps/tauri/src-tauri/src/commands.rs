//! Commands the webview calls.

use std::sync::{Arc, OnceLock};

use tauri::ipc::Response;

use crate::fonts::SystemFonts;

/// The system font index, built on first use (it scans every font folder).
#[derive(Default)]
pub struct FontIndex(Arc<OnceLock<SystemFonts>>);

/// Every font file of `family`, packed into one binary response: a
/// little-endian `u32` file count, then each file as a `u32` length and its
/// bytes. `apps/tauri/src/system-fonts.ts` unpacks it.
#[tauri::command]
pub async fn system_font_family(
    index: tauri::State<'_, FontIndex>,
    family: String,
) -> Result<Response, String> {
    let index = Arc::clone(&index.0);
    tauri::async_runtime::spawn_blocking(move || {
        let files = index.get_or_init(SystemFonts::load).family_files(&family);
        pack(&files).map(Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn pack(files: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let length = |n: usize| u32::try_from(n).map_err(|_| "font file too large".to_owned());
    let mut packed = Vec::with_capacity(4 + files.iter().map(|f| 4 + f.len()).sum::<usize>());
    packed.extend_from_slice(&length(files.len())?.to_le_bytes());
    for file in files {
        packed.extend_from_slice(&length(file.len())?.to_le_bytes());
        packed.extend_from_slice(file);
    }
    Ok(packed)
}

/// Pick a local file and hand it to the operating system. The path never
/// enters the vault API. Cancellation is a successful no-op.
#[cfg(desktop)]
#[tauri::command]
pub async fn pick_file_in_system_app(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_opener::OpenerExt;

    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_title("Open file")
            .blocking_pick_file()
    })
    .await
    .map_err(|error| error.to_string())?;
    if let Some(file) = picked {
        let path = file.into_path().map_err(|error| error.to_string())?;
        app.opener()
            .open_path(path.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}
