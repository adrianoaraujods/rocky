//! The frame around Rocky's window (ADR-0033): who draws the title bar and
//! the buttons that minimise, maximise and close. It belongs to the device,
//! not to a vault, and is read before the window is made: on Wayland a window
//! keeps the frame it was made with, so a change waits for a restart.

use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

/// Keep in step with `WindowFrame` in `packages/client/src/window.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowFrame {
    /// No title bar: the app's own buttons are at the end of its row of tabs.
    #[default]
    Hidden,
    /// A title bar the app draws.
    Rocky,
    /// The desktop's title bar.
    Native,
}

/// The file the choice is kept in.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    frame: WindowFrame,
}

pub struct WindowFrameSetting {
    /// Where the choice is saved; `None` keeps it in memory (launch tests).
    file: Option<PathBuf>,
    /// The frame the window was made with.
    current: WindowFrame,
    /// The frame the next start uses.
    next: Mutex<WindowFrame>,
}

/// What the webview is told of the frame.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct FrameState {
    current: WindowFrame,
    next: WindowFrame,
}

impl WindowFrameSetting {
    /// The choice saved in `file`. A missing or unreadable file is the
    /// default.
    pub fn new(file: Option<PathBuf>) -> Self {
        let current = file
            .as_ref()
            .and_then(|file| fs::read(file).ok())
            .and_then(|bytes| serde_json::from_slice::<Saved>(&bytes).ok())
            .unwrap_or_default()
            .frame;
        Self {
            file,
            current,
            next: Mutex::new(current),
        }
    }

    /// Whether the desktop draws the frame.
    pub fn decorated(&self) -> bool {
        self.current == WindowFrame::Native
    }

    fn state(&self) -> FrameState {
        FrameState {
            current: self.current,
            next: *self.next.lock().unwrap_or_else(PoisonError::into_inner),
        }
    }

    /// Saves the frame the next start uses.
    fn choose(&self, frame: WindowFrame) -> std::io::Result<()> {
        let mut next = self.next.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(file) = &self.file {
            if let Some(parent) = file.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(file, serde_json::to_vec_pretty(&Saved { frame })?)?;
        }
        *next = frame;
        Ok(())
    }
}

#[tauri::command]
pub fn window_frame(setting: tauri::State<'_, WindowFrameSetting>) -> FrameState {
    setting.state()
}

#[tauri::command]
pub fn choose_window_frame(
    setting: tauri::State<'_, WindowFrameSetting>,
    frame: WindowFrame,
) -> Result<(), String> {
    setting.choose(frame).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_frame_is_hidden_until_one_is_chosen() {
        let dir = tempfile::tempdir().unwrap();
        let setting = WindowFrameSetting::new(Some(dir.path().join("window.json")));

        assert!(!setting.decorated());
        assert_eq!(setting.state().current, WindowFrame::Hidden);
    }

    #[test]
    fn a_choice_waits_for_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("data/window.json");
        let setting = WindowFrameSetting::new(Some(file.clone()));

        setting.choose(WindowFrame::Native).unwrap();

        assert_eq!(
            setting.state(),
            FrameState {
                current: WindowFrame::Hidden,
                next: WindowFrame::Native,
            }
        );
        assert!(!setting.decorated());
        assert!(WindowFrameSetting::new(Some(file)).decorated());
    }

    #[test]
    fn an_unreadable_file_is_the_default() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("window.json");
        fs::write(&file, r#"{"frame":"sparkly"}"#).unwrap();

        let setting = WindowFrameSetting::new(Some(file));

        assert_eq!(setting.state().current, WindowFrame::Hidden);
    }

    #[test]
    fn a_choice_that_cannot_be_saved_is_not_taken() {
        let dir = tempfile::tempdir().unwrap();
        // The file's place is a folder.
        let setting = WindowFrameSetting::new(Some(dir.path().to_path_buf()));

        assert!(setting.choose(WindowFrame::Rocky).is_err());
        assert_eq!(setting.state().next, WindowFrame::Hidden);
    }
}
