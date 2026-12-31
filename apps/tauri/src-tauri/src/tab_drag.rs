//! Dragging a tab out of a window (ADR-0046). Most desktops go on telling a page
//! where the pointer is, and `windows::pointed_at` which window is there. Wayland
//! tells neither which window is there nor where, so on it the drag becomes the
//! desktop's own as it leaves the window, and the page under the pointer gets the
//! events of that.

/// Whether a drag between windows has to be the desktop's own.
#[tauri::command]
pub fn drags_by_desktop() -> bool {
    !crate::windows::tells_position()
}

/// How a drag of the desktop's own ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Dropped {
    /// Something took it: a page of the app, which got a `drop`.
    Taken,
    /// Nothing did, or the desktop cancelled it, which it does not tell apart.
    Outside,
}

/// Makes the press on the calling window a drag of the desktop's own, with
/// `title` at the pointer, and resolves as it ends.
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn drag_tab(window: tauri::Window, title: String) -> Result<Dropped, String> {
    use tauri::Manager as _;

    let (done, ended) = tokio::sync::oneshot::channel();
    window
        .clone()
        .run_on_main_thread(move || linux::start(&window, &title, done))
        .map_err(|error| error.to_string())?;
    ended.await.map_err(|error| error.to_string())?
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn drag_tab(_title: String) -> Result<Dropped, String> {
    Err("Tabs are not dragged this way here".to_owned())
}

#[cfg(target_os = "linux")]
mod linux {
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;

    use gtk::gdk::DragAction;
    use gtk::glib::{Propagation, SignalHandlerId};
    use gtk::prelude::*;
    use tokio::sync::oneshot::Sender;

    use super::Dropped;

    /// What the drag offers. Every page takes a drag with data of this type, which
    /// is WebKitGTK's own for what only its pages read, and no other app does.
    /// The pages know from each other which tab it is, so there is nothing in it.
    const TARGET: &str = "org.webkitgtk.WebKit.custom-pasteboard-data";

    /// How far the title is from the pointer.
    const GAP: i32 = 12;

    pub fn start(window: &tauri::Window, title: &str, done: Sender<Result<Dropped, String>>) {
        let window = match window.gtk_window() {
            Ok(window) => window,
            Err(error) => {
                let _ = done.send(Err(error.to_string()));
                return;
            }
        };
        let outcome = Rc::new(Cell::new(Dropped::Taken));
        let handlers: Rc<RefCell<Vec<SignalHandlerId>>> = Rc::default();
        let done = Cell::new(Some(done));

        let data = window.connect_drag_data_get(|_, _, data, _, _| {
            data.set(&data.target(), 8, &[]);
        });
        let failed = window.connect_drag_failed({
            let outcome = outcome.clone();
            move |_, _, _| {
                outcome.set(Dropped::Outside);
                // No animation of it going back.
                Propagation::Stop
            }
        });
        let end = window.connect_drag_end({
            let handlers = handlers.clone();
            move |window, _| {
                for handler in handlers.take() {
                    window.disconnect(handler);
                }
                if let Some(done) = done.take() {
                    let _ = done.send(Ok(outcome.get()));
                }
            }
        });
        handlers.borrow_mut().extend([data, failed, end]);

        let targets =
            gtk::TargetList::new(&[gtk::TargetEntry::new(TARGET, gtk::TargetFlags::empty(), 0)]);
        let button = i32::try_from(gtk::gdk::BUTTON_PRIMARY).unwrap_or(1);
        let drag =
            window.drag_begin_with_coordinates(&targets, DragAction::MOVE, button, None, -1, -1);
        match drag {
            Some(drag) => {
                let label = gtk::Label::new(Some(title));
                label.set_margin(GAP / 2);
                label.show();
                drag.drag_set_icon_widget(&label, -GAP, -GAP);
            }
            // The button is up already. Dropping what waits for the end says so.
            None => {
                for handler in handlers.take() {
                    window.disconnect(handler);
                }
            }
        }
    }
}
