//! Files explicitly selected in the native picker, independent of the vault.
use std::{collections::HashMap, path::PathBuf, sync::Mutex};

use serde::Serialize;
use tauri::ipc::Response;

#[derive(Default)]
pub struct SelectedFiles(Mutex<HashMap<String, PathBuf>>);

#[derive(Serialize)]
pub struct SelectedFile {
    id: String,
    name: String,
}

impl SelectedFiles {
    fn insert(&self, path: PathBuf) -> Result<SelectedFile, String> {
        let path = path.canonicalize().map_err(|e| e.to_string())?;
        if !path.is_file() {
            return Err("Selected path is not a file".into());
        }
        let name = path
            .file_name()
            .ok_or("Selected file has no name")?
            .to_string_lossy()
            .into_owned();
        let mut files = self.0.lock().map_err(|e| e.to_string())?;
        if let Some((id, _)) = files.iter().find(|(_, existing)| **existing == path) {
            return Ok(SelectedFile {
                id: id.clone(),
                name,
            });
        }
        // IDs are session-local handles, not paths supplied by the webview.
        let id = files.len().to_string();
        files.insert(id.clone(), path);
        Ok(SelectedFile { id, name })
    }

    fn path(&self, id: &str) -> Result<PathBuf, String> {
        let files = self.0.lock().map_err(|e| e.to_string())?;
        let path = files.get(id).ok_or("Unknown selected file")?;
        // Do not follow a replacement symlink to a different file.
        if path.canonicalize().map_err(|e| e.to_string())? != *path {
            return Err("Selected file path changed".into());
        }
        Ok(path.clone())
    }
}

#[tauri::command]
pub async fn pick_file(
    app: tauri::AppHandle,
    files: tauri::State<'_, SelectedFiles>,
) -> Result<Option<SelectedFile>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Open file")
            .blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    picked
        .map(|file| files.insert(file.into_path().map_err(|e| e.to_string())?))
        .transpose()
}

/// Asks where to save a new file, offering `name`, and writes the base64
/// `bytes` there; false when the user cancels.
#[tauri::command]
pub async fn save_file_as(
    app: tauri::AppHandle,
    name: String,
    bytes: String,
) -> Result<bool, String> {
    use base64::Engine as _;
    use tauri_plugin_dialog::DialogExt;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(bytes)
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .set_title("Save file")
            .set_file_name(&name);
        if let Some((_, extension)) = name.rsplit_once('.') {
            dialog = dialog.add_filter(extension.to_uppercase(), &[extension]);
        }
        let Some(file) = dialog.blocking_save_file() else {
            return Ok(false);
        };
        let path = file.into_path().map_err(|e| e.to_string())?;
        std::fs::write(path, bytes).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Returns raw bytes; UTF-8 text can be decoded by the caller.
#[tauri::command]
pub fn read_selected_file(
    files: tauri::State<'_, SelectedFiles>,
    id: String,
) -> Result<Response, String> {
    std::fs::read(files.path(&id)?)
        .map(Response::new)
        .map_err(|e| e.to_string())
}

/// Writes raw bytes, including UTF-8 encoded text.
#[tauri::command]
pub fn write_selected_file(
    files: tauri::State<'_, SelectedFiles>,
    id: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    std::fs::write(files.path(&id)?, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_selected_file(
    app: tauri::AppHandle,
    files: tauri::State<'_, SelectedFiles>,
    id: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(
            files.path(&id)?.to_string_lossy().into_owned(),
            None::<&str>,
        )
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_selected_files_are_resolved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        std::fs::write(&path, [0, 255, 42]).unwrap();
        let files = SelectedFiles::default();
        assert!(files.path(path.to_str().unwrap()).is_err());
        let selected = files.insert(path.clone()).unwrap();
        assert_eq!(files.insert(path.clone()).unwrap().id, selected.id);
        assert_eq!(selected.name, "note.txt");
        assert_eq!(
            std::fs::read(files.path(&selected.id).unwrap()).unwrap(),
            [0, 255, 42]
        );
        std::fs::write(files.path(&selected.id).unwrap(), "hello").unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "hello");
        assert!(files.path("unknown").is_err());
    }
}
