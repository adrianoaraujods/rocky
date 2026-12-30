//! Signing in: one user, whose password is checked with argon2 against the
//! hash the server was started with.

use argon2::Argon2;
use argon2::password_hash::PasswordVerifier;
use argon2::password_hash::phc::PasswordHash;
use axum::extract::Request;
use axum::http::{Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use axum_login::{AuthUser, AuthnBackend, UserId};
use serde::Deserialize;
use serde_json::json;

use crate::api::ApiError;

/// The only user.
#[derive(Debug, Clone)]
pub struct User {
    /// The password hash: a new password ends every session.
    hash: Vec<u8>,
}

impl AuthUser for User {
    type Id = u8;

    fn id(&self) -> Self::Id {
        0
    }

    fn session_auth_hash(&self) -> &[u8] {
        &self.hash
    }
}

#[derive(Debug, Clone)]
pub struct Backend {
    hash: String,
}

impl Backend {
    pub fn new(hash: &str) -> Result<Self, String> {
        PasswordHash::new(hash).map_err(|error| format!("Invalid password hash: {error}"))?;
        Ok(Self {
            hash: hash.to_owned(),
        })
    }

    fn user(&self) -> User {
        User {
            hash: self.hash.as_bytes().to_vec(),
        }
    }
}

#[derive(Clone, Deserialize)]
pub struct Credentials {
    password: String,
}

impl AuthnBackend for Backend {
    type User = User;
    type Credentials = Credentials;
    type Error = std::convert::Infallible;

    async fn authenticate(&self, credentials: Credentials) -> Result<Option<User>, Self::Error> {
        let hash = self.hash.clone();
        // argon2 is slow on purpose; keep it off the async workers.
        let matches = tokio::task::spawn_blocking(move || {
            PasswordHash::new(&hash).is_ok_and(|hash| {
                Argon2::default()
                    .verify_password(credentials.password.as_bytes(), &hash)
                    .is_ok()
            })
        })
        .await
        .unwrap_or(false);
        Ok(matches.then(|| self.user()))
    }

    async fn get_user(&self, _: &UserId<Self>) -> Result<Option<User>, Self::Error> {
        Ok(Some(self.user()))
    }
}

pub type AuthSession = axum_login::AuthSession<Backend>;

/// `/session`: whether the browser is signed in (GET), signing in (POST)
/// and out (DELETE).
pub fn router() -> Router {
    Router::new().route("/session", get(session).post(sign_in).delete(sign_out))
}

async fn session(auth: AuthSession) -> Json<serde_json::Value> {
    Json(json!({ "signedIn": auth.user().await.is_some() }))
}

async fn sign_in(auth: AuthSession, Json(credentials): Json<Credentials>) -> Response {
    let Ok(Some(user)) = auth.authenticate(credentials).await else {
        return ApiError::new(StatusCode::UNAUTHORIZED, "Unauthorized", "Wrong password")
            .into_response();
    };
    if auth.login(&user).await.is_err() {
        return ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unknown",
            "The session could not be saved",
        )
        .into_response();
    }
    StatusCode::NO_CONTENT.into_response()
}

async fn sign_out(auth: AuthSession) -> Response {
    match auth.logout().await {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(_) => ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unknown",
            "The session could not be ended",
        )
        .into_response(),
    }
}

/// Leaves the browser's session cookie to signing in and out. `tower-sessions`
/// also has it deleted in the answer to any request of a session the server
/// does not know (any more), and such an answer may come after the browser
/// signed in again: the cookie deleted would be the new one.
pub async fn keep_newer_cookie(request: Request, next: Next) -> Response {
    let signs_in_or_out = request.uri().path() == "/api/session"
        && matches!(*request.method(), Method::POST | Method::DELETE);
    let mut response = next.run(request).await;
    if !(signs_in_or_out && response.status().is_success()) {
        response.headers_mut().remove(header::SET_COOKIE);
    }
    response
}

/// Lets the request through only for a signed-in browser.
pub async fn require_sign_in(auth: AuthSession, request: Request, next: Next) -> Response {
    if auth.user().await.is_none() {
        return ApiError::new(StatusCode::UNAUTHORIZED, "Unauthorized", "Sign in first")
            .into_response();
    }
    next.run(request).await
}
