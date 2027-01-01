//! What the device, not a vault, keeps of Rocky's window (ADR-0033). It is read
//! before the window is made.
//! - The frame: who draws the title bar and the buttons that minimise, maximise
//!   and close. On Wayland a window keeps the frame it was made with, so a
//!   change waits for a restart.
//! - The zoom: the scale of the whole app, which changes at once.

use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter as _, LogicalSize, Manager as _, Runtime, Webview, Window};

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

/// The scales the app can have; 1 is its natural size. Keep in step with
/// `ZOOM_STEPS` in `packages/app/src/app-zoom.tsx`.
const ZOOMS: std::ops::RangeInclusive<f64> = 0.5..=3.0;

/// The smallest window at the app's natural size.
pub const SMALLEST: LogicalSize<f64> = LogicalSize::new(360.0, 480.0);

/// What a zoomed app needs at least, in its own pixels: room for its bars and
/// some lines of a note.
const NEEDED: LogicalSize<f64> = LogicalSize::new(240.0, 320.0);

/// The file the choices are kept in.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    frame: WindowFrame,
    zoom: f64,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            frame: WindowFrame::default(),
            zoom: 1.0,
        }
    }
}

pub struct WindowSettings {
    /// Where the choices are saved; `None` keeps them in memory (launch tests).
    file: Option<PathBuf>,
    /// The frame the window was made with.
    current: WindowFrame,
    /// The frame the next start uses, and the scale the app has.
    saved: Mutex<Saved>,
}

/// What the webview is told: `WindowState` in `packages/client/src/window.ts`.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    frame: WindowFrame,
    next_frame: WindowFrame,
    zoom: f64,
}

impl WindowSettings {
    /// The choices saved in `file`. A missing or unreadable file is the
    /// default.
    pub fn new(file: Option<PathBuf>) -> Self {
        let mut saved = file
            .as_ref()
            .and_then(|file| fs::read(file).ok())
            .and_then(|bytes| serde_json::from_slice::<Saved>(&bytes).ok())
            .unwrap_or_default();
        // A scale no one chose here could leave nothing to be seen.
        saved.zoom = saved.zoom.clamp(*ZOOMS.start(), *ZOOMS.end());
        Self {
            file,
            current: saved.frame,
            saved: Mutex::new(saved),
        }
    }

    /// Whether the desktop draws the frame.
    pub fn decorated(&self) -> bool {
        self.current == WindowFrame::Native
    }

    /// The scale of the app and of the web pages over it.
    pub fn zoom(&self) -> f64 {
        self.saved().zoom
    }

    fn saved(&self) -> MutexGuard<'_, Saved> {
        self.saved.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn state(&self) -> WindowState {
        let saved = *self.saved();
        WindowState {
            frame: self.current,
            next_frame: saved.frame,
            zoom: saved.zoom,
        }
    }

    /// Saves the choices as `change` leaves them. What cannot be saved is not
    /// taken.
    fn save(&self, change: impl FnOnce(&mut Saved)) -> std::io::Result<()> {
        let mut saved = self.saved();
        let mut next = *saved;
        change(&mut next);
        if let Some(file) = &self.file {
            if let Some(parent) = file.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(file, serde_json::to_vec_pretty(&next)?)?;
        }
        *saved = next;
        Ok(())
    }

    fn choose_frame(&self, frame: WindowFrame) -> std::io::Result<()> {
        self.save(|saved| saved.frame = frame)
    }

    fn choose_zoom(&self, zoom: f64) -> Result<(), String> {
        if !ZOOMS.contains(&zoom) {
            return Err(format!("The app cannot have a scale of {zoom}"));
        }
        self.save(|saved| saved.zoom = zoom)
            .map_err(|error| error.to_string())
    }
}

/// The smallest window for an app at `zoom`, on a screen with this much room.
fn smallest(zoom: f64, room: Option<LogicalSize<f64>>) -> LogicalSize<f64> {
    let length = |smallest: f64, needed: f64, room: Option<f64>| {
        (needed * zoom)
            .min(room.unwrap_or(f64::INFINITY))
            .max(smallest)
    };
    LogicalSize::new(
        length(SMALLEST.width, NEEDED.width, room.map(|room| room.width)),
        length(SMALLEST.height, NEEDED.height, room.map(|room| room.height)),
    )
}

/// Keeps `window` large enough for an app at `zoom`.
pub fn fit_window<R: Runtime>(window: &Window<R>, zoom: f64) -> tauri::Result<()> {
    let room = window
        .current_monitor()?
        .map(|monitor| monitor.work_area().size.to_logical(monitor.scale_factor()));
    let least = smallest(zoom, room);
    window.set_min_size(Some(least))?;
    let size = window
        .inner_size()?
        .to_logical::<f64>(window.scale_factor()?);
    if size.width < least.width || size.height < least.height {
        window.set_size(LogicalSize::new(
            size.width.max(least.width),
            size.height.max(least.height),
        ))?;
    }
    Ok(())
}

#[tauri::command]
pub fn window_state(settings: tauri::State<'_, WindowSettings>) -> WindowState {
    settings.state()
}

/// Saves the frame the next start uses.
#[tauri::command]
pub fn choose_window_frame(
    settings: tauri::State<'_, WindowSettings>,
    frame: WindowFrame,
) -> Result<(), String> {
    settings
        .choose_frame(frame)
        .map_err(|error| error.to_string())
}

/// Saves the app's scale, gives it to every webview there is, and tells the
/// app's other windows.
#[tauri::command]
pub fn set_zoom(
    app: AppHandle,
    caller: Webview,
    settings: tauri::State<'_, WindowSettings>,
    zoom: f64,
) -> Result<(), String> {
    settings.choose_zoom(zoom)?;
    for webview in app.webviews().into_values() {
        webview.set_zoom(zoom).map_err(|error| error.to_string())?;
    }
    for window in app.windows().into_values() {
        fit_window(&window, zoom).map_err(|error| error.to_string())?;
    }
    for label in app.windows().into_keys() {
        if label != caller.label() {
            app.emit_to(label, "zoom-changed", zoom)
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_frame_is_hidden_until_one_is_chosen() {
        let dir = tempfile::tempdir().unwrap();
        let settings = WindowSettings::new(Some(dir.path().join("window.json")));

        assert!(!settings.decorated());
        assert_eq!(settings.state().frame, WindowFrame::Hidden);
    }

    #[test]
    fn a_choice_waits_for_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("data/window.json");
        let settings = WindowSettings::new(Some(file.clone()));

        settings.choose_frame(WindowFrame::Native).unwrap();

        assert_eq!(
            settings.state(),
            WindowState {
                frame: WindowFrame::Hidden,
                next_frame: WindowFrame::Native,
                zoom: 1.0,
            }
        );
        assert!(!settings.decorated());
        assert!(WindowSettings::new(Some(file)).decorated());
    }

    #[test]
    fn an_unreadable_file_is_the_default() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("window.json");
        fs::write(&file, r#"{"frame":"sparkly"}"#).unwrap();

        let settings = WindowSettings::new(Some(file));

        assert_eq!(settings.state().frame, WindowFrame::Hidden);
    }

    #[test]
    fn a_choice_that_cannot_be_saved_is_not_taken() {
        let dir = tempfile::tempdir().unwrap();
        // The file's place is a folder.
        let settings = WindowSettings::new(Some(dir.path().to_path_buf()));

        assert!(settings.choose_frame(WindowFrame::Rocky).is_err());
        assert_eq!(settings.state().next_frame, WindowFrame::Hidden);
    }

    #[test]
    fn the_zoom_is_kept_beside_the_frame() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("window.json");
        // As Rocky wrote it before it could zoom.
        fs::write(&file, r#"{"frame":"rocky"}"#).unwrap();
        let settings = WindowSettings::new(Some(file.clone()));
        assert_eq!(settings.zoom(), 1.0);

        settings.choose_zoom(1.5).unwrap();
        assert_eq!(settings.zoom(), 1.5);
        settings.choose_frame(WindowFrame::Native).unwrap();

        assert_eq!(
            WindowSettings::new(Some(file)).state(),
            WindowState {
                frame: WindowFrame::Native,
                next_frame: WindowFrame::Native,
                zoom: 1.5,
            }
        );
    }

    #[test]
    fn a_zoom_that_leaves_nothing_to_see_is_not_taken() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("window.json");
        fs::write(&file, r#"{"zoom":400}"#).unwrap();
        let settings = WindowSettings::new(Some(file));
        assert_eq!(settings.zoom(), 3.0);

        for refused in [0.0, 0.4, 3.1, f64::NAN] {
            assert!(settings.choose_zoom(refused).is_err(), "{refused}");
        }
        assert_eq!(settings.zoom(), 3.0);
    }

    #[test]
    fn a_zoomed_app_needs_a_larger_window_that_its_screen_still_holds() {
        let screen = Some(LogicalSize::new(1366.0, 768.0));
        for (zoom, room, expected) in [
            (0.5, screen, (360.0, 480.0)),
            (1.5, screen, (360.0, 480.0)),
            (2.0, screen, (480.0, 640.0)),
            (3.0, None, (720.0, 960.0)),
            (3.0, screen, (720.0, 768.0)),
        ] {
            let size = smallest(zoom, room);
            assert_eq!((size.width, size.height), expected, "{zoom}");
        }
    }
}
