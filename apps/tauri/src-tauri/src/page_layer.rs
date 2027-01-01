//! Puts web pages over the app on Linux. The webview library stacks every
//! webview of a window in one GTK box, each with a share of its height, and
//! has no say in where one is. Here the app is in a `GtkOverlay`, with the
//! pages laid over it where the app says.

use gtk::gdk::{Cursor, EventType, ModifierType, WindowEdge};
use gtk::glib::Propagation;
use gtk::prelude::*;
use tauri::webview::PlatformWebview;
use tauri::{LogicalPosition, LogicalSize, Runtime, Webview};

/// Puts the app's own webview, the only one there is yet, in a layer that
/// takes pages. Moving a webview draws it anew, so this comes before it shows
/// anything.
///
/// The box new webviews are made in is kept in the layer, unseen, so that a
/// page is first seen in its place. The layer is in a frame of its own to turn
/// off how Tauri resizes a window by its webviews' edges, which it does only
/// where they are that near to the window: see [`resize_by_edges`].
pub fn prepare<R: Runtime>(app: &Webview<R>) -> tauri::Result<()> {
    app.with_webview(|webview| {
        let Some(view) = widget(&webview) else {
            return;
        };
        let Some(holder) = parent::<gtk::Box>(&view) else {
            return;
        };
        let Some(window) = parent::<gtk::Window>(&holder) else {
            return;
        };
        let layer = gtk::Overlay::new();
        // By itself, a layer never makes a webview smaller than it once was.
        // What is before a page counts as part of it here; GTK then leaves the
        // margins out.
        layer.connect_get_child_position(|_, page| {
            Some(gtk::Rectangle::new(
                0,
                0,
                page.margin_start() + page.width_request().max(1),
                page.margin_top() + page.height_request().max(1),
            ))
        });
        holder.remove(&view);
        window.remove(&holder);
        layer.add(&view);
        layer.add_overlay(&holder);
        holder.hide();
        let frame = gtk::Box::new(gtk::Orientation::Vertical, 0);
        frame.pack_start(&layer, true, true, 0);
        window.add(&frame);
        frame.show();
        layer.show();
        resize_by_edges(&view);
        view.grab_focus();
    })
}

/// Puts `page` at its place over the app, taking it out of the box it was made
/// in first.
pub fn place<R: Runtime>(
    page: &Webview<R>,
    position: LogicalPosition<f64>,
    size: LogicalSize<f64>,
) -> tauri::Result<()> {
    let (left, top) = (position.x.round(), position.y.round());
    // Edges are rounded, not sizes, so that the page ends where its panel does.
    let width = (position.x + size.width).round() - left;
    let height = (position.y + size.height).round() - top;
    page.with_webview(move |webview| {
        let Some(view) = widget(&webview) else {
            return;
        };
        view.set_margin_start(pixels(left));
        view.set_margin_top(pixels(top));
        view.set_size_request(pixels(width).max(1), pixels(height).max(1));
        if let Some(holder) = parent::<gtk::Box>(&view)
            && let Some(layer) = parent::<gtk::Overlay>(&holder)
        {
            holder.remove(&view);
            layer.add_overlay(&view);
            resize_by_edges(&view);
        }
    })
}

/// How near to its window's edge a pointer resizes it.
const EDGE: i32 = 5;

/// Has a window without a frame resized by its edges where `view` covers them.
/// Tauri's own way of it takes every move of the pointer on and beyond an edge
/// from the page, also while a button is down. The page then knows nothing of a
/// drag that leaves the window, which one of a tab to another window has to.
fn resize_by_edges(view: &gtk::Widget) {
    view.connect_motion_notify_event(|view, event| {
        let held =
            ModifierType::BUTTON1_MASK | ModifierType::BUTTON2_MASK | ModifierType::BUTTON3_MASK;
        if event.state().intersects(held) {
            return Propagation::Proceed;
        }
        let Some((_, edge)) = resized_at(view, event.position()) else {
            return Propagation::Proceed;
        };
        if let Some(own) = view.window() {
            own.set_cursor(Cursor::from_name(&own.display(), cursor_of(edge)).as_ref());
        }
        Propagation::Stop
    });
    view.connect_button_press_event(|view, event| {
        if event.button() != gtk::gdk::BUTTON_PRIMARY {
            return Propagation::Proceed;
        }
        let Some((window, edge)) = resized_at(view, event.position()) else {
            return Propagation::Proceed;
        };
        let (x, y) = event.root();
        window.begin_resize_drag(edge, 1, x as i32, y as i32, event.time());
        Propagation::Stop
    });
    view.connect_touch_event(|view, event| {
        if event.event_type() == EventType::TouchBegin
            && let Some(at) = event.coords()
            && let Some((x, y)) = event.root_coords()
            && let Some(device) = event.device()
            && let Some((window, edge)) = resized_at(view, at)
            && let Some(window) = window.window()
        {
            window.begin_resize_drag_for_device(edge, &device, 0, x as i32, y as i32, event.time());
        }
        Propagation::Proceed
    });
}

/// The window of `view` and its edge at `at` in `view`, where it is resized
/// from there.
fn resized_at(view: &gtk::Widget, (x, y): (f64, f64)) -> Option<(gtk::Window, WindowEdge)> {
    let window = view.toplevel()?.downcast::<gtk::Window>().ok()?;
    if window.is_decorated() || !window.is_resizable() || window.is_maximized() {
        return None;
    }
    let at = view.translate_coordinates(&window, x as i32, y as i32)?;
    let size = (window.allocated_width(), window.allocated_height());
    Some((window, edge_at(at, size)?))
}

/// The edge of a window of `size` that `x`, `y` is on.
fn edge_at((x, y): (i32, i32), (width, height): (i32, i32)) -> Option<WindowEdge> {
    let (left, right) = (x < EDGE, x >= width - EDGE);
    let (top, bottom) = (y < EDGE, y >= height - EDGE);
    Some(match (left, right, top, bottom) {
        (true, _, true, _) => WindowEdge::NorthWest,
        (true, _, _, true) => WindowEdge::SouthWest,
        (true, ..) => WindowEdge::West,
        (_, true, true, _) => WindowEdge::NorthEast,
        (_, true, _, true) => WindowEdge::SouthEast,
        (_, true, ..) => WindowEdge::East,
        (_, _, true, _) => WindowEdge::North,
        (_, _, _, true) => WindowEdge::South,
        _ => return None,
    })
}

/// The name CSS and GDK have for the pointer at `edge`.
fn cursor_of(edge: WindowEdge) -> &'static str {
    match edge {
        WindowEdge::NorthWest => "nw-resize",
        WindowEdge::North => "n-resize",
        WindowEdge::NorthEast => "ne-resize",
        WindowEdge::West => "w-resize",
        WindowEdge::East => "e-resize",
        WindowEdge::SouthWest => "sw-resize",
        WindowEdge::South => "s-resize",
        WindowEdge::SouthEast => "se-resize",
        _ => "default",
    }
}

fn widget<R: Runtime>(webview: &PlatformWebview<R>) -> Option<gtk::Widget> {
    let webview = webview.downcast_ref::<tauri_runtime_wry::Webview>()?;
    Some(webview.inner().upcast())
}

/// What `widget` is directly in, when that is a `T`.
fn parent<T: IsA<gtk::Widget>>(widget: &impl IsA<gtk::Widget>) -> Option<T> {
    widget.parent()?.downcast().ok()
}

/// GTK takes margins up to 32,767, more than any window is wide.
#[allow(clippy::cast_possible_truncation)]
fn pixels(length: f64) -> i32 {
    length.clamp(0.0, 32_767.0) as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_has_its_edges_and_corners() {
        let at = |x, y| edge_at((x, y), (800, 600));
        assert_eq!(at(400, 300), None);
        assert_eq!(at(5, 5), None);
        assert_eq!(at(4, 300), Some(WindowEdge::West));
        assert_eq!(at(795, 300), Some(WindowEdge::East));
        assert_eq!(at(400, 0), Some(WindowEdge::North));
        assert_eq!(at(400, 599), Some(WindowEdge::South));
        assert_eq!(at(0, 0), Some(WindowEdge::NorthWest));
        assert_eq!(at(799, 599), Some(WindowEdge::SouthEast));
    }
}
