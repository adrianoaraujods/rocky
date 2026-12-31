//! Makes a PDF of a page of the app, a Markdown note (ADR-0045), without a
//! dialog. WebKitGTK prints only the whole page of a webview, so the page is
//! in one of its own, which no window has and in which no script runs.

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use gtk::glib;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager as _};
use tokio::sync::oneshot;
use webkit2gtk::{
    LoadEvent, PrintOperation, PrintOperationExt, SettingsExt, WebContext, WebView, WebViewExt,
};

use crate::pdf_links::put_links;

/// The margins of the paper, as in `markdown-page.css`: WebKitGTK does not read
/// those of a page's styles.
const MARGIN_MM: f64 = 20.0;

/// A page that is not a PDF by now is given up. One of 200 pages takes a second.
const TIMEOUT: Duration = Duration::from_secs(120);

/// The PDF of `html`, with the web addresses `links` where it marks them.
#[tauri::command]
pub async fn print_page(
    app: AppHandle,
    html: String,
    links: Vec<String>,
) -> Result<Response, String> {
    // Only this user can read what is in it, and it goes with everything in it.
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let file = folder.path().join("page.pdf");
    let uri = glib::filename_to_uri(&file, None).map_err(|e| e.to_string())?;
    let (done, printed) = oneshot::channel();
    app.run_on_main_thread(move || Printing::start(&html, uri.into(), done))
        .map_err(|e| e.to_string())?;
    printed.await.map_err(|e| e.to_string())??;
    tauri::async_runtime::spawn_blocking(move || {
        let pdf = std::fs::read(file).map_err(|e| e.to_string())?;
        put_links(&pdf, &links)
            .map(Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

type Done = oneshot::Sender<Result<(), String>>;

/// A page being printed. It lives until it is done, held by its own signals.
struct Printing {
    view: RefCell<Option<WebView>>,
    operation: RefCell<Option<PrintOperation>>,
    done: RefCell<Option<Done>>,
}

impl Printing {
    fn start(html: &str, uri: String, done: Done) {
        // It shares nothing with the app, and keeps nothing.
        let view = WebView::with_context(&WebContext::new_ephemeral());
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_javascript(false);
            settings.set_print_backgrounds(true);
        }
        let printing = Rc::new(Self {
            view: RefCell::new(Some(view.clone())),
            operation: RefCell::new(None),
            done: RefCell::new(Some(done)),
        });
        let job = Rc::clone(&printing);
        view.connect_load_changed(move |view, event| {
            if event == LoadEvent::Finished {
                job.print(view, &uri);
            }
        });
        let job = Rc::clone(&printing);
        view.connect_web_process_terminated(move |_, _| {
            job.finish(Err("the page's process ended".to_owned()));
        });
        glib::timeout_add_local_once(TIMEOUT, move || {
            printing.finish(Err("it took too long".to_owned()));
        });
        view.load_html(html, None);
    }

    fn print(self: &Rc<Self>, view: &WebView, uri: &str) {
        let settings = gtk::PrintSettings::new();
        // GTK finds its printer for files by its name, in the user's language.
        settings.set_printer(&glib::dgettext(Some("gtk30"), "Print to File"));
        settings.set("output-file-format", Some("pdf"));
        settings.set("output-uri", Some(uri));
        // The paper is the one of the user's region.
        let paper = gtk::PageSetup::new();
        for set_margin in [
            gtk::PageSetup::set_top_margin,
            gtk::PageSetup::set_right_margin,
            gtk::PageSetup::set_bottom_margin,
            gtk::PageSetup::set_left_margin,
        ] {
            set_margin(&paper, MARGIN_MM, gtk::Unit::Mm);
        }
        let operation = PrintOperation::new(view);
        operation.set_print_settings(&settings);
        operation.set_page_setup(&paper);
        // A failure is told of first, and then the end too.
        let job = Rc::clone(self);
        operation.connect_failed(move |_, error| job.finish(Err(error.to_string())));
        let job = Rc::clone(self);
        operation.connect_finished(move |_| job.finish(Ok(())));
        operation.print();
        self.operation.replace(Some(operation));
    }

    fn finish(&self, result: Result<(), String>) {
        if let Some(done) = self.done.take() {
            // The app may be gone.
            let _ = done.send(result);
        }
        self.view.take();
        self.operation.take();
    }
}
