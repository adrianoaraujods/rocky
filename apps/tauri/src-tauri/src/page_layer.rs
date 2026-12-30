//! Puts web pages over the app on Linux. The webview library stacks every
//! webview of a window in one GTK box, each with a share of its height, and
//! has no say in where one is. Here the app is in a `GtkOverlay`, with the
//! pages laid over it where the app says.

use gtk::prelude::*;
use tauri::webview::PlatformWebview;
use tauri::{LogicalPosition, LogicalSize, Runtime, Webview};

/// Puts the app's own webview, the only one there is yet, in a layer that
/// takes pages. Moving a webview draws it anew, so this comes before it shows
/// anything.
///
/// The window then holds the layer, which holds the webview: Tauri resizes a
/// window without a frame by its webviews' edges only where they are that near
/// to it. The box new webviews are made in is kept in the layer, unseen, so
/// that a page is first seen in its place.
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
        window.add(&layer);
        layer.show();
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
        }
    })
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
