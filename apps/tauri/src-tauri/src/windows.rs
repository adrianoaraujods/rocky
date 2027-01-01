//! The app's windows (ADR-0046): `main`, which has the sidebars and says which
//! others there are, and those the user opens beside it, each with an app page
//! of its own. The pages talk to each other with events
//! (`packages/client/src/windows.ts`; keep the two in step); this makes the
//! windows, and tells of those that are there.

use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Emitter as _, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
};

use crate::template_scripts::TemplateScripts;
use crate::terminal::Terminals;
use crate::window_settings::{self, WindowSettings};

/// The label of the window with the sidebars.
pub const MAIN: &str = "main";

/// What the label of every other window of the app starts with, which the
/// capability file names too.
const PREFIX: &str = "window-";

/// How large the app's windows are at first.
const FIRST_SIZE: LogicalSize<f64> = LogicalSize::new(1000.0, 760.0);

/// How much of a window's top has to be on a screen for the user to move it.
const HOLD: f64 = 60.0;

/// Whether `label` is that of one of the app's own windows.
pub fn is_app_window(label: &str) -> bool {
    label == MAIN || label.starts_with(PREFIX)
}

/// The windows whose pages listen to the others, the one last used at the end.
#[derive(Default)]
pub struct Listening(Mutex<Vec<String>>);

impl Listening {
    fn lock(&self) -> MutexGuard<'_, Vec<String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn add(&self, label: &str) {
        let mut labels = self.lock();
        if !labels.iter().any(|one| one == label) {
            labels.push(label.to_owned());
        }
    }

    /// The window `label` is the one in use now: it goes last.
    fn raise(&self, label: &str) {
        let mut labels = self.lock();
        if let Some(at) = labels.iter().position(|one| one == label) {
            labels[at..].rotate_left(1);
        }
    }

    fn remove(&self, label: &str) {
        self.lock().retain(|one| one != label);
    }

    fn others(&self, label: &str) -> Vec<String> {
        let mut labels = self.lock().clone();
        labels.retain(|one| one != label);
        labels
    }
}

/// Where a window is, in the desktop's own pixels: `WindowPlace` in
/// `packages/client/src/windows.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct WindowPlace {
    width: f64,
    height: f64,
    /// Missing where the desktop does not tell, as on Wayland.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    y: Option<f64>,
    #[serde(default)]
    maximized: bool,
}

/// Part of the desktop, in its own pixels.
#[derive(Clone, Copy)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Whether a window as wide as `width` at `x`, `y` can be taken hold of on one of
/// `screens`: one that was there before may be gone.
fn within_reach(x: f64, y: f64, width: f64, screens: &[Area]) -> bool {
    screens.iter().any(|screen| {
        x + width >= screen.x + HOLD
            && x <= screen.x + screen.width - HOLD
            && y >= screen.y - 1.0
            && y <= screen.y + screen.height - HOLD
    })
}

fn screens<R: Runtime>(app: &impl Manager<R>) -> Vec<Area> {
    app.app_handle()
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let position = monitor.position().to_logical::<f64>(scale);
            let size = monitor.size().to_logical::<f64>(scale);
            Area {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }
        })
        .collect()
}

/// Makes the window `label`, with the frame and the zoom the device has.
pub fn make<R: Runtime>(
    app: &impl Manager<R>,
    label: &str,
    place: Option<WindowPlace>,
    init_script: Option<String>,
) -> tauri::Result<WebviewWindow<R>> {
    let settings = app.state::<WindowSettings>();
    let size = place
        .filter(|place| place.width.is_finite() && place.height.is_finite())
        .map_or(FIRST_SIZE, |place| {
            LogicalSize::new(
                place.width.max(window_settings::SMALLEST.width),
                place.height.max(window_settings::SMALLEST.height),
            )
        });
    let mut window = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title("Rocky")
        .decorations(settings.decorated())
        .inner_size(size.width, size.height)
        .min_inner_size(
            window_settings::SMALLEST.width,
            window_settings::SMALLEST.height,
        )
        .maximized(place.is_some_and(|place| place.maximized))
        // A script waits for the user as long as its question is open, which a
        // page loaded anew does not show.
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Started {
                window.state::<TemplateScripts>().stop_of(window.label());
            }
        });
    if let Some(WindowPlace {
        x: Some(x),
        y: Some(y),
        ..
    }) = place
        && within_reach(x, y, size.width, &screens(app))
    {
        window = window.position(x, y);
    }
    if let Some(script) = init_script {
        window = window.initialization_script(script);
    }
    let window = window.build()?;
    #[cfg(target_os = "linux")]
    crate::page_layer::prepare(window.as_ref())?;
    // Before the page draws anything, so that nothing jumps.
    let zoom = settings.zoom();
    window.set_zoom(zoom)?;
    window_settings::fit_window(&window.as_ref().window(), zoom)?;
    Ok(window)
}

/// What is left of a window that is gone: its terminals end, and the others are
/// told. Those beside the main one go with it.
pub fn on_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if !is_app_window(window.label()) {
        return;
    }
    let app = window.app_handle();
    if matches!(event, WindowEvent::Focused(true)) {
        app.state::<Listening>().raise(window.label());
    }
    if !matches!(event, WindowEvent::Destroyed) {
        return;
    }
    app.state::<Listening>().remove(window.label());
    app.state::<Terminals>().close_of(window.label());
    app.state::<TemplateScripts>().stop_of(window.label());
    if window.label() == MAIN {
        for (label, other) in app.windows() {
            if label != MAIN {
                let _ = other.destroy();
            }
        }
    } else {
        let _ = app.emit("window-closed", window.label());
    }
}

fn failed(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Opens the window `name` beside the main one, which alone may.
#[tauri::command]
pub async fn open_window(
    app: AppHandle,
    window: Window,
    name: String,
    place: Option<WindowPlace>,
) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("Only the main window opens others".to_owned());
    }
    if name == MAIN || !is_app_window(&name) {
        return Err(format!("\"{name}\" is no name for a window"));
    }
    make(&app, &name, place, None).map(|_| ()).map_err(failed)
}

/// Closes the window `name` at once, for the main window, which has had it save.
#[tauri::command]
pub fn close_window(app: AppHandle, window: Window, name: String) -> Result<(), String> {
    if window.label() != MAIN || name == MAIN || !is_app_window(&name) {
        return Err(format!("\"{name}\" cannot be closed from here"));
    }
    match app.get_window(&name) {
        Some(other) => other.destroy().map_err(failed),
        None => Ok(()),
    }
}

/// The page of the calling window listens to the others from now on.
#[tauri::command]
pub fn window_listens(listening: tauri::State<'_, Listening>, window: Window) {
    listening.add(window.label());
}

/// The other windows that listen.
#[tauri::command]
pub fn other_windows(listening: tauri::State<'_, Listening>, window: Window) -> Vec<String> {
    listening.others(window.label())
}

/// Brings the calling window before the others, as far as the desktop lets it.
#[tauri::command]
pub fn show_window(window: Window) -> Result<(), String> {
    window.unminimize().map_err(failed)?;
    window.set_focus().map_err(failed)
}

/// Where the calling window is.
#[tauri::command]
pub fn window_place(window: Window) -> Result<WindowPlace, String> {
    let scale = window.scale_factor().map_err(failed)?;
    let size = window
        .inner_size()
        .map_err(failed)?
        .to_logical::<f64>(scale);
    let position: Option<LogicalPosition<f64>> = if tells_position() {
        window
            .outer_position()
            .ok()
            .map(|position| position.to_logical(scale))
    } else {
        None
    };
    Ok(WindowPlace {
        width: size.width,
        height: size.height,
        x: position.map(|position| position.x),
        y: position.map(|position| position.y),
        maximized: window.is_maximized().map_err(failed)?,
    })
}

/// A place on the desktop, as a page sees it: `PointedAt` in
/// `packages/client/src/windows.ts`.
#[derive(Debug, PartialEq, Serialize)]
pub struct PointedAt {
    /// The other window that is there, if one is.
    window: Option<String>,
    /// From the corner of that window's page, or else of the desktop.
    x: f64,
    y: f64,
}

/// What is at `x`, `y` of the calling window's page, outside of it. Of windows
/// that overlap it is the one last used. Not for Wayland, which tells no window
/// where it is.
#[tauri::command]
pub fn pointed_at(
    app: AppHandle,
    listening: tauri::State<'_, Listening>,
    window: Window,
    x: f64,
    y: f64,
) -> Result<PointedAt, String> {
    let scale = window.scale_factor().map_err(failed)?;
    let origin = window.inner_position().map_err(failed)?;
    let point = (
        f64::from(origin.x) + x * scale,
        f64::from(origin.y) + y * scale,
    );
    let pages = listening
        .others(window.label())
        .into_iter()
        .rev()
        .filter_map(|label| {
            let other = app.get_window(&label)?;
            if !other.is_visible().ok()? || other.is_minimized().ok()? {
                return None;
            }
            let origin = other.inner_position().ok()?;
            let size = other.inner_size().ok()?;
            let area = Area {
                x: origin.x.into(),
                y: origin.y.into(),
                width: size.width.into(),
                height: size.height.into(),
            };
            Some((label, area, other.scale_factor().ok()?))
        });
    Ok(find_page(point, scale, pages))
}

/// The first of `pages`, each with its scale, that `point` is on, both in the
/// screen's pixels. `scale` is for a point on none.
fn find_page(
    (x, y): (f64, f64),
    scale: f64,
    mut pages: impl Iterator<Item = (String, Area, f64)>,
) -> PointedAt {
    let found = pages.find(|(_, area, _)| {
        (area.x..area.x + area.width).contains(&x) && (area.y..area.y + area.height).contains(&y)
    });
    match found {
        Some((label, area, own)) => PointedAt {
            window: Some(label),
            x: (x - area.x) / own,
            y: (y - area.y) / own,
        },
        None => PointedAt {
            window: None,
            x: x / scale,
            y: y / scale,
        },
    }
}

/// Whether the desktop says where a window is, and puts it where it is asked to.
#[cfg(target_os = "linux")]
pub fn tells_position() -> bool {
    use gtk::prelude::*;
    // Commands that are not async run on the main thread, as GTK asks.
    gtk::gdk::Display::default().is_some_and(|display| !display.type_().name().contains("Wayland"))
}

#[cfg(not(target_os = "linux"))]
pub fn tells_position() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREENS: [Area; 2] = [
        Area {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
        },
        Area {
            x: 1920.0,
            y: 0.0,
            width: 1280.0,
            height: 1024.0,
        },
    ];

    #[test]
    fn only_the_apps_own_windows_count_as_such() {
        assert!(is_app_window("main"));
        assert!(is_app_window("window-3f"));
        assert!(!is_app_window("web-page-1"));
        assert!(!is_app_window(""));
    }

    #[test]
    fn a_window_goes_back_only_where_it_can_be_taken_hold_of() {
        assert!(within_reach(100.0, 100.0, 800.0, &SCREENS));
        assert!(within_reach(2000.0, 0.0, 800.0, &SCREENS));
        // Partly out on the left, with enough of it to hold.
        assert!(within_reach(-700.0, 10.0, 800.0, &SCREENS));
        // On a screen that was taken away.
        assert!(!within_reach(3300.0, 100.0, 800.0, &SCREENS));
        assert!(!within_reach(2000.0, 100.0, 800.0, &SCREENS[..1]));
        // Its top is above the screen, or below it.
        assert!(!within_reach(100.0, -200.0, 800.0, &SCREENS));
        assert!(!within_reach(100.0, 1070.0, 800.0, &SCREENS));
    }

    #[test]
    fn a_window_is_told_of_the_others_that_listen() {
        let listening = Listening::default();
        for label in ["main", "window-1", "window-1", "window-2"] {
            listening.add(label);
        }
        assert_eq!(listening.others("window-1"), ["main", "window-2"]);
        listening.raise("window-1");
        assert_eq!(listening.others("main"), ["window-2", "window-1"]);
        listening.remove("window-2");
        assert_eq!(listening.others("main"), ["window-1"]);
    }

    #[test]
    fn a_point_is_on_the_first_window_there() {
        let area = |x, width| Area {
            x,
            y: 100.0,
            width,
            height: 400.0,
        };
        let pages = || {
            [
                ("window-1".to_owned(), area(1000.0, 400.0), 2.0),
                ("main".to_owned(), area(900.0, 900.0), 1.0),
            ]
            .into_iter()
        };
        let at = |x, y| {
            let PointedAt { window, x, y } = find_page((x, y), 2.0, pages());
            (window, x, y)
        };
        assert_eq!(at(1100.0, 200.0), (Some("window-1".into()), 50.0, 50.0));
        assert_eq!(at(1400.0, 200.0), (Some("main".into()), 500.0, 100.0));
        assert_eq!(at(1100.0, 500.0), (None, 550.0, 250.0));
    }

    #[test]
    fn a_place_is_written_as_the_client_reads_it() {
        let place: WindowPlace = serde_json::from_str(r#"{"width":800,"height":600}"#).unwrap();
        assert_eq!((place.x, place.maximized), (None, false));
        assert_eq!(
            serde_json::to_string(&place).unwrap(),
            r#"{"width":800.0,"height":600.0,"maximized":false}"#
        );
    }
}
