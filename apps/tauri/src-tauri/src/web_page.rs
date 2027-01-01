//! Web pages (issue #101, desktop only): each web page tab shows its page in
//! a child webview of the window the tab is in, laid over the app's webview
//! where the tab's content area is. The app's page moves and shows it through these
//! commands as the panel moves, resizes and hides; `@rocky/client/web-pages`
//! is the other side. Keep the two in step.
//!
//! What a page may do:
//! - It runs in a webview of its own, never the app's. The capability
//!   files name the app's windows only and no remote URL, so a page has no
//!   Tauri IPC: it cannot call these commands, nor any plugin's.
//! - Only `http:` and `https:` addresses load, from the app and from any
//!   navigation inside a page; a page's popups are handed to the app as
//!   events, never opened by the shell; downloads are refused.
//! - Only the app's webview in the page's window may drive it.

use std::sync::atomic::{AtomicU32, Ordering};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{LogicalPosition, LogicalSize, Manager as _, Url, Webview, WebviewUrl};

#[cfg(target_os = "linux")]
use crate::page_layer::place;
use crate::window_settings::WindowSettings;
use crate::windows::is_app_window;

/// The label prefix of a web page's webview; the page's id follows.
const LABEL_PREFIX: &str = "web-page-";

/// Counts the pages opened, for their ids.
#[derive(Default)]
pub struct WebPages(AtomicU32);

/// What a page tells the app: `WebPageEvent` in `@rocky/client/web-pages`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum PageEvent {
    Navigated {
        url: String,
        can_go_back: bool,
        can_go_forward: bool,
    },
    Title {
        title: String,
    },
    Loading {
        loading: bool,
    },
    /// The page asked for a new window; the app opens a tab for it.
    NewWindow {
        url: String,
    },
}

/// The webview label of page `id`.
fn label(id: u32) -> String {
    format!("{LABEL_PREFIX}{id}")
}

/// An address a page may load: `http:` and `https:` only.
fn web_url(text: &str) -> Result<Url, String> {
    let url: Url = text
        .parse()
        .map_err(|_| format!("\"{text}\" is not an address"))?;
    match url.scheme() {
        "http" | "https" => Ok(url),
        other => Err(format!("Only http and https addresses open, not {other}:")),
    }
}

/// Whether a page may navigate to `url` by itself (a link, a redirect).
fn navigation_allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") || url.as_str() == "about:blank"
}

/// Where and how large a page is, in the window's pixels from its top left: the
/// app's own, times its zoom.
/// Refuses what no layout produces, so a bad call cannot place a webview
/// somewhere odd.
fn bounds(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(LogicalPosition<f64>, LogicalSize<f64>), String> {
    if ![x, y, width, height].iter().all(|n| n.is_finite()) {
        return Err("The page's bounds must be finite numbers".to_owned());
    }
    // A hidden or collapsed panel measures zero; a webview needs some size.
    Ok((
        LogicalPosition::new(x, y),
        LogicalSize::new(width.max(1.0), height.max(1.0)),
    ))
}

#[cfg(not(target_os = "linux"))]
fn place<R: tauri::Runtime>(
    page: &Webview<R>,
    position: LogicalPosition<f64>,
    size: LogicalSize<f64>,
) -> tauri::Result<()> {
    page.set_position(position)?;
    page.set_size(size)
}

/// Only the app's own pages may drive web pages: not a page, not a frame. Each
/// app window's webview has the window's label.
fn require_app(caller: &str) -> Result<(), String> {
    if is_app_window(caller) {
        Ok(())
    } else {
        Err("Only the app's windows open web pages".to_owned())
    }
}

/// Page `id`, for `caller`, the app's webview in the same window.
fn page(caller: &Webview, id: u32) -> Result<Webview, String> {
    require_app(caller.label())?;
    caller
        .get_webview(&label(id))
        .filter(|page| page.window().label() == caller.label())
        .ok_or_else(|| format!("Web page {id} is not open"))
}

fn failed(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Opens a page at `url` in a child webview at the given place. `events`
/// carries what the page reports as the user browses.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn web_page_open(
    caller: Webview,
    pages: tauri::State<'_, WebPages>,
    settings: tauri::State<'_, WindowSettings>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
    events: Channel<PageEvent>,
) -> Result<u32, String> {
    require_app(caller.label())?;
    let url = web_url(&url)?;
    let (position, size) = bounds(x, y, width, height)?;
    let window = caller.window();
    let id = pages.0.fetch_add(1, Ordering::SeqCst) + 1;

    let on_load = events.clone();
    let on_title = events.clone();
    let on_window = events;
    let builder = WebviewBuilder::new(label(id), WebviewUrl::External(url))
        .position(position)
        .size(size)
        .on_navigation(navigation_allowed)
        .on_page_load(move |webview, payload| {
            let url = payload.url().to_string();
            let _ = on_load.send(PageEvent::Navigated {
                url,
                can_go_back: webview.can_go_back().unwrap_or(false),
                can_go_forward: webview.can_go_forward().unwrap_or(false),
            });
            let _ = on_load.send(PageEvent::Loading {
                loading: matches!(payload.event(), PageLoadEvent::Started),
            });
        })
        .on_document_title_changed(move |_, title| {
            let _ = on_title.send(PageEvent::Title { title });
        })
        .on_new_window(move |url, _| {
            if navigation_allowed(&url) {
                let _ = on_window.send(PageEvent::NewWindow {
                    url: url.to_string(),
                });
            }
            NewWindowResponse::Deny
        })
        // A page cannot save files to disk without the user seeing it.
        .on_download(|_, _| false);
    let webview = window.add_child(builder).map_err(failed)?;
    #[cfg(target_os = "linux")]
    place(&webview, position, size).map_err(failed)?;
    webview.set_zoom(settings.zoom()).map_err(failed)?;
    if !visible {
        webview.hide().map_err(failed)?;
    }
    Ok(id)
}

/// Moves and resizes page `id`.
#[tauri::command]
pub fn web_page_set_bounds(
    caller: Webview,
    id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let (position, size) = bounds(x, y, width, height)?;
    let webview = page(&caller, id)?;
    place(&webview, position, size).map_err(failed)
}

/// Shows or hides page `id`, as its tab comes in front or goes behind.
#[tauri::command]
pub fn web_page_set_visible(caller: Webview, id: u32, visible: bool) -> Result<(), String> {
    let webview = page(&caller, id)?;
    if visible {
        webview.show().map_err(failed)
    } else {
        webview.hide().map_err(failed)
    }
}

/// Loads `url` in page `id`.
#[tauri::command]
pub fn web_page_navigate(caller: Webview, id: u32, url: String) -> Result<(), String> {
    let url = web_url(&url)?;
    page(&caller, id)?.navigate(url).map_err(failed)
}

/// Goes back in page `id`'s history.
#[tauri::command]
pub fn web_page_back(caller: Webview, id: u32) -> Result<(), String> {
    page(&caller, id)?.go_back().map_err(failed)
}

/// Goes forward in page `id`'s history.
#[tauri::command]
pub fn web_page_forward(caller: Webview, id: u32) -> Result<(), String> {
    page(&caller, id)?.go_forward().map_err(failed)
}

/// Reloads page `id`.
#[tauri::command]
pub fn web_page_reload(caller: Webview, id: u32) -> Result<(), String> {
    page(&caller, id)?.reload().map_err(failed)
}

/// Destroys page `id`'s webview. A page already gone is not an error.
#[tauri::command]
pub fn web_page_close(caller: Webview, id: u32) -> Result<(), String> {
    require_app(caller.label())?;
    if let Ok(webview) = page(&caller, id) {
        webview.close().map_err(failed)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_http_and_https_addresses_open() {
        assert!(web_url("https://example.com/a?b=1#c").is_ok());
        assert!(web_url("http://localhost:8080/").is_ok());
        for refused in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<p>x</p>",
            "tauri://localhost/index.html",
            "ipc://localhost/web_page_open",
            "about:blank",
            "example.com",
            "",
        ] {
            assert!(web_url(refused).is_err(), "{refused} must not open");
        }
    }

    #[test]
    fn a_page_navigates_to_web_addresses_and_a_blank_page_only() {
        let allowed = |text: &str| navigation_allowed(&text.parse().unwrap());
        assert!(allowed("https://example.com/next"));
        assert!(allowed("http://example.com/"));
        assert!(allowed("about:blank"));
        assert!(!allowed("file:///etc/passwd"));
        assert!(!allowed("tauri://localhost/"));
        assert!(!allowed("ipc://localhost/x"));
        assert!(!allowed("javascript:alert(1)"));
    }

    #[test]
    fn labels_never_collide_with_the_apps_windows() {
        assert_eq!(label(3), "web-page-3");
        assert!(!is_app_window(&label(1)));
    }

    #[test]
    fn bounds_must_be_finite_and_never_collapse_to_nothing() {
        let (position, size) = bounds(10.0, 20.5, 300.0, 200.0).unwrap();
        assert_eq!((position.x, position.y), (10.0, 20.5));
        assert_eq!((size.width, size.height), (300.0, 200.0));

        let (_, size) = bounds(0.0, 0.0, 0.0, -4.0).unwrap();
        assert_eq!((size.width, size.height), (1.0, 1.0));

        assert!(bounds(f64::NAN, 0.0, 1.0, 1.0).is_err());
        assert!(bounds(0.0, f64::INFINITY, 1.0, 1.0).is_err());
    }

    #[test]
    fn only_the_apps_windows_drive_pages() {
        assert!(require_app("main").is_ok());
        assert!(require_app("window-1").is_ok());
        assert!(require_app("web-page-1").is_err());
        assert!(require_app("").is_err());
    }

    #[test]
    fn events_are_written_as_the_client_reads_them() {
        let json = |event: PageEvent| serde_json::to_string(&event).unwrap();
        assert_eq!(
            json(PageEvent::Navigated {
                url: "https://example.com/".to_owned(),
                can_go_back: true,
                can_go_forward: false,
            }),
            r#"{"type":"navigated","url":"https://example.com/","canGoBack":true,"canGoForward":false}"#
        );
        assert_eq!(
            json(PageEvent::Title {
                title: "Example".to_owned()
            }),
            r#"{"type":"title","title":"Example"}"#
        );
        assert_eq!(
            json(PageEvent::Loading { loading: true }),
            r#"{"type":"loading","loading":true}"#
        );
        assert_eq!(
            json(PageEvent::NewWindow {
                url: "https://example.com/".to_owned()
            }),
            r#"{"type":"new-window","url":"https://example.com/"}"#
        );
    }

    /// A web page has no IPC: the capabilities name the app's windows only and
    /// list no remote URL, so no page's webview is granted anything.
    #[test]
    fn the_capabilities_reach_the_apps_windows_alone() {
        for (text, windows) in [
            (
                include_str!("../capabilities/default.json"),
                serde_json::json!(["main", "window-*"]),
            ),
            (
                include_str!("../capabilities/main.json"),
                serde_json::json!(["main"]),
            ),
        ] {
            let capability: serde_json::Value = serde_json::from_str(text).unwrap();
            assert_eq!(capability["windows"], windows);
            assert!(capability.get("webviews").is_none());
            assert!(capability.get("remote").is_none());
        }
    }
}
