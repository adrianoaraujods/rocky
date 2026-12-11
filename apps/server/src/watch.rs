//! Watches the server's vault folder and carries index deltas to browsers.
//! The Worker transport uses the same one-second reconciling sweep (issue
//! #60); here each delta goes to every signed-in WebSocket subscriber.

use std::time::Duration;

use axum::extract::State as Extract;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use rocky_core::IndexDelta;
use tokio::sync::broadcast::{self, error::RecvError};

use crate::SharedVault;
use crate::api::State;

/// How often the watcher reconciles the index with the vault folder.
const WATCH: Duration = Duration::from_secs(1);

/// Starts the vault watcher. The returned sender feeds every WebSocket.
pub fn spawn(vault: SharedVault) -> broadcast::Sender<IndexDelta> {
    let (changes, _) = broadcast::channel(16);
    let sender = changes.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(WATCH);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            // A storage hiccup or a vault being reopened skips this sweep;
            // the next one reconciles, as on the Worker transport.
            let Ok(Some(delta)) = vault.lock().await.rescan().await else {
                continue;
            };
            // No browsers is normal; keep watching for the next subscriber.
            let _ = sender.send(delta);
        }
    });
    changes
}

/// Upgrades `GET /api/vault/events`. The API's sign-in middleware runs first,
/// so the browser's session cookie protects this route like every vault call.
pub async fn events(Extract(state): Extract<State>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.on_upgrade(|socket| stream(socket, state))
}

async fn stream(mut socket: WebSocket, state: State) {
    let mut changes = state.changes.subscribe();
    loop {
        tokio::select! {
            delta = changes.recv() => {
                match delta {
                    Ok(delta) => {
                        let Ok(text) = serde_json::to_string(&delta) else {
                            continue;
                        };
                        if socket.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => break,
                }
            }
            message = socket.recv() => {
                match message {
                    // Binary and text messages have no meaning here; pings
                    // are handled by the WebSocket implementation.
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }
}
