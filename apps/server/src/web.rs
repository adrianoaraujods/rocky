//! The web app: the files of the web build, with its `index.html` marked so
//! the app knows a Rocky server serves it and picks the HTTP transport.

use std::path::{Path, PathBuf};

use axum::Router;
use axum::http::{StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use tower_http::services::ServeDir;

/// What `index.html` gets in its `<head>`; `apps/web` looks for it.
pub const SERVER_MARK: &str = r#"<meta name="rocky-server" content="">"#;

#[derive(Clone)]
pub struct Web {
    dir: PathBuf,
}

impl Web {
    /// The web build in `dir`; fails when it has no `index.html`.
    pub fn new(dir: &Path) -> Result<Self, String> {
        if !dir.join("index.html").is_file() {
            return Err(format!(
                "No web build in {} (build it with `pnpm build`, or set ROCKY_WEB_DIR)",
                dir.display()
            ));
        }
        Ok(Self {
            dir: dir.to_owned(),
        })
    }

    pub fn router(self) -> Router {
        let index = {
            let web = self.clone();
            move || async move { web.index().await }
        };
        Router::new()
            .route("/", get(index.clone()))
            .route("/index.html", get(index.clone()))
            .fallback_service(ServeDir::new(&self.dir).fallback(get(index)))
    }

    /// `index.html`, read on each request so a new web build is picked up.
    async fn index(&self) -> Response {
        match tokio::fs::read_to_string(self.dir.join("index.html")).await {
            Ok(html) => (
                [(header::CACHE_CONTROL, "no-cache")],
                Html(html.replacen("</head>", &format!("{SERVER_MARK}</head>"), 1)),
            )
                .into_response(),
            Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
        }
    }
}
