//! Rocky's self-hosted server (ADR-0019): `rocky-core` runs natively on a
//! vault folder on this machine's disk, and the browser reaches it over the
//! HTTP API `@rocky/client/http` calls. The same process serves the web app.
//!
//! One user signs in with the password from the environment, checked with
//! argon2, and gets a session cookie (`axum-login`, `tower-sessions`). HTTPS
//! comes from the user's reverse proxy.

mod api;
mod auth;
mod properties;
mod watch;
mod web;

use std::path::PathBuf;
use std::sync::Arc;

use argon2::Argon2;
use argon2::password_hash::PasswordHasher;
use axum::Router;
use axum_login::AuthManagerLayerBuilder;
use rocky_core::{FolderStorage, Vault};
use tokio::sync::Mutex;
use tower_sessions::cookie::SameSite;
use tower_sessions::cookie::time::Duration;
use tower_sessions::{Expiry, MemoryStore, SessionManagerLayer};

/// How a server runs.
#[derive(Debug, Clone)]
pub struct Config {
    /// The vault folder.
    pub vault: PathBuf,
    /// The web build to serve (`apps/web/dist`).
    pub web_dir: PathBuf,
    /// The password, as an argon2 PHC string (see [`hash_password`]).
    pub password_hash: String,
    /// Whether the session cookie is only sent over HTTPS. True behind the
    /// user's HTTPS reverse proxy; false only for plain HTTP.
    pub secure_cookie: bool,
}

impl Config {
    /// Reads the configuration from the environment:
    ///
    /// - `ROCKY_VAULT`: the vault folder (required);
    /// - `ROCKY_PASSWORD`, or `ROCKY_PASSWORD_HASH` (an argon2 PHC string),
    ///   one of them required;
    /// - `ROCKY_WEB_DIR`: the web build, by default `apps/web/dist` of this
    ///   checkout;
    /// - `ROCKY_SECURE_COOKIE`: `false` to send the session cookie over plain
    ///   HTTP; `true` by default.
    pub fn from_env() -> Result<Self, String> {
        let var = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
        let vault = var("ROCKY_VAULT").ok_or("Set ROCKY_VAULT to the vault folder")?;
        let password_hash = match (var("ROCKY_PASSWORD_HASH"), var("ROCKY_PASSWORD")) {
            (Some(hash), _) => {
                argon2::password_hash::phc::PasswordHash::new(&hash)
                    .map_err(|error| format!("ROCKY_PASSWORD_HASH is not a PHC string: {error}"))?;
                hash
            }
            (None, Some(password)) => hash_password(&password)?,
            (None, None) => return Err("Set ROCKY_PASSWORD (or ROCKY_PASSWORD_HASH)".into()),
        };
        let web_dir = var("ROCKY_WEB_DIR").map_or_else(
            || PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../web/dist")),
            PathBuf::from,
        );
        let secure_cookie = match var("ROCKY_SECURE_COOKIE").as_deref() {
            None | Some("true" | "1") => true,
            Some("false" | "0") => false,
            Some(other) => {
                return Err(format!(
                    "ROCKY_SECURE_COOKIE must be true or false, not {other:?}"
                ));
            }
        };
        Ok(Self {
            vault: PathBuf::from(vault),
            web_dir,
            password_hash,
            secure_cookie,
        })
    }
}

/// `password` as an argon2id PHC string, with a random salt.
pub fn hash_password(password: &str) -> Result<String, String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|hash| hash.to_string())
        .map_err(|error| format!("The password could not be hashed: {error}"))
}

/// The open vault, shared by every request; calls run one at a time.
pub(crate) type SharedVault = Arc<Mutex<Vault<FolderStorage>>>;

/// The server: the HTTP API under `/api`, and the web app.
pub async fn app(config: Config) -> Result<Router, String> {
    let vault = config.vault.canonicalize().map_err(|error| {
        format!(
            "The vault folder {} cannot be opened: {error}",
            config.vault.display()
        )
    })?;
    let opened = Vault::open(
        FolderStorage::new(&vault)
            .map_err(|error| error.to_string())?
            .watched(),
    )
    .await
    .map_err(|error| error.to_string())?;
    let web = web::Web::new(&config.web_dir)?;

    let sessions = SessionManagerLayer::new(MemoryStore::default())
        .with_name("rocky.sid")
        .with_secure(config.secure_cookie)
        .with_same_site(SameSite::Strict)
        .with_http_only(true)
        .with_expiry(Expiry::OnInactivity(Duration::days(30)));
    let backend = auth::Backend::new(&config.password_hash)?;
    let auth = AuthManagerLayerBuilder::new(backend, sessions).build();

    let shared_vault = Arc::new(Mutex::new(opened));
    let changes = watch::spawn(shared_vault.clone());
    let api = api::router(api::State {
        vault: shared_vault,
        root: vault,
        changes,
    });
    Ok(Router::new()
        .nest("/api", auth::router().merge(api).fallback(api::not_found))
        .merge(web.router())
        .layer(auth)
        .layer(axum::middleware::from_fn(auth::keep_newer_cookie)))
}
