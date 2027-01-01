//! What a template's script can ask of Rocky while it runs (ADR-0042): a small
//! HTTP API on `127.0.0.1`, the same for every language. It asks the user and
//! reads notes; it changes nothing. `docs/template-scripts.md` describes it.
//!
//! Every program on the device can reach the port, and so can a web page in the
//! user's browser. So each request needs the key of this run, which only the
//! script was given, and one that a web page could have made is refused before
//! its key is even looked at: a page can have a name of its own lead to
//! `127.0.0.1`, but not hide that name in `Host`.

use std::convert::Infallible;
use std::ffi::OsString;
use std::io;
use std::net::{Ipv4Addr, TcpListener};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, Request, State};
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use rocky_core::VaultPath;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tokio::sync::oneshot;

use super::lock;
use crate::open_vault::{OpenVault, TurnGuard};
use crate::vault::CommandError;

/// The most a request may send.
const MOST_ASKED: usize = 64 * 1024;

/// How often a response that waits for the user sends a space, for the clients
/// that give up on a silent one.
const KEEP_ALIVE: Duration = Duration::from_secs(15);

/// Something the script asks the user, the body of `POST /ask`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Question {
    pub question: String,
    /// The answer there is to begin with.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    /// The only answers there are.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
}

impl Question {
    fn check(&self) -> Result<(), &'static str> {
        if self.question.trim().is_empty() {
            return Err("The question is empty.");
        }
        let Some(options) = &self.options else {
            return Ok(());
        };
        if options.is_empty() {
            return Err("The options are empty: leave them out for any answer.");
        }
        match &self.default {
            Some(default) if !options.contains(default) => Err("The default is not an option."),
            _ => Ok(()),
        }
    }
}

/// What the window that runs the script hears: `ScriptEvent` in
/// `packages/client/src/tauri.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "event", rename_all = "lowercase")]
pub enum Told {
    /// To be shown to the user, until it is answered or withdrawn.
    Asked {
        id: u64,
        #[serde(flatten)]
        question: Question,
    },
    /// The script no longer waits for the answer.
    Withdrawn { id: u64 },
}

/// What the API of a run answers from.
pub struct Host {
    pub vault: OpenVault,
    /// The folder of the vault that the script is in. Another one may be opened
    /// while it runs, which is not this script's to read.
    pub root: PathBuf,
    pub tell: Box<dyn Fn(Told) + Send + Sync>,
}

/// The questions of a run. One at a time is shown.
#[derive(Default)]
pub struct Questions {
    /// Held by the one that is shown; the others wait in line.
    turn: tokio::sync::Mutex<()>,
    shown: Mutex<Option<(u64, oneshot::Sender<String>)>>,
    last: AtomicU64,
    waiting: AtomicUsize,
}

impl Questions {
    /// Whether the script waits for the user.
    pub fn are_open(&self) -> bool {
        self.waiting.load(Ordering::SeqCst) > 0
    }

    /// Gives `text` to the question `id`, unless that was withdrawn.
    pub fn answer(&self, id: u64, text: String) {
        let mut shown = lock(&self.shown);
        if let Some((_, answer)) = shown.take_if(|(of, _)| *of == id) {
            let _ = answer.send(text);
        }
    }

    /// The user's answer. Dropping this withdraws the question.
    async fn ask(&self, host: &Host, question: Question) -> String {
        let _turn = self.turn.lock().await;
        let id = self.last.fetch_add(1, Ordering::SeqCst) + 1;
        let (answer, answered) = oneshot::channel();
        *lock(&self.shown) = Some((id, answer));
        let _shown = OnDrop(|| {
            if lock(&self.shown).take_if(|(of, _)| *of == id).is_some() {
                (host.tell)(Told::Withdrawn { id });
            }
        });
        (host.tell)(Told::Asked { id, question });
        match answered.await {
            Ok(text) => text,
            // Its sender goes only with an answer, or with this.
            Err(_) => std::future::pending().await,
        }
    }
}

struct OnDrop<F: FnMut()>(F);

impl<F: FnMut()> Drop for OnDrop<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

/// The API of a run whose script has yet to start.
pub struct Opened {
    runtime: tokio::runtime::Runtime,
    listener: TcpListener,
    address: String,
    key: String,
}

impl Opened {
    /// Takes a free port, and makes the key.
    pub fn new() -> io::Result<Self> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let address = listener.local_addr()?.to_string();
        let mut key = [0_u8; 32];
        getrandom::fill(&mut key).map_err(io::Error::other)?;
        let key = key.iter().map(|byte| format!("{byte:02x}")).collect();
        Ok(Self {
            runtime,
            listener,
            address,
            key,
        })
    }

    /// Tells the script where the API is, in its environment: only the user can
    /// read that, while anyone on the device can see the arguments.
    pub fn tell(&self, command: &mut Command) {
        command
            .env("ROCKY_API_URL", format!("http://{}", self.address))
            .env("ROCKY_API_KEY", &self.key);
        // A proxy would get the key, and could not reach this device.
        for (name, other) in [("no_proxy", "NO_PROXY"), ("NO_PROXY", "no_proxy")] {
            let set = std::env::var_os(name).or_else(|| std::env::var_os(other));
            command.env(name, with_this_device(set.unwrap_or_default()));
        }
    }

    /// Answers until the result is dropped.
    pub fn serve(self, questions: Arc<Questions>, host: Arc<Host>) -> io::Result<Serving> {
        self.serve_with(questions, host, KEEP_ALIVE)
    }

    pub(super) fn serve_with(
        self,
        questions: Arc<Questions>,
        host: Arc<Host>,
        keep_alive: Duration,
    ) -> io::Result<Serving> {
        let (end, ended) = oneshot::channel::<Infallible>();
        let app = router(Arc::new(Api {
            address: self.address,
            key: Sha256::digest(&self.key).into(),
            questions,
            host,
            keep_alive,
        }));
        let (runtime, listener) = (self.runtime, self.listener);
        let thread = std::thread::Builder::new()
            .name("template-script-api".into())
            .spawn(move || {
                runtime.block_on(async {
                    let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
                        return;
                    };
                    tokio::select! {
                        _ = axum::serve(listener, app) => {}
                        _ = ended => {}
                    }
                });
                // The runtime goes here, and each connection with it.
            })?;
        Ok(Serving {
            end: Some(end),
            thread: Some(thread),
        })
    }
}

/// `NO_PROXY` with this device in it.
fn with_this_device(set: OsString) -> OsString {
    // Alone, it stands for everything.
    if set.is_empty() || set == "*" {
        return if set.is_empty() {
            "127.0.0.1".into()
        } else {
            set
        };
    }
    let mut set = set;
    set.push(",127.0.0.1");
    set
}

/// A running API. Once it is dropped, its port is closed and its key opens
/// nothing.
pub struct Serving {
    end: Option<oneshot::Sender<Infallible>>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Serving {
    fn drop(&mut self) {
        self.end.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct Api {
    /// The one `Host` there is.
    address: String,
    /// The hash of the key: comparing hashes takes no longer for a key that is
    /// nearly right.
    key: [u8; 32],
    questions: Arc<Questions>,
    host: Arc<Host>,
    keep_alive: Duration,
}

/// What went wrong, as `{ "error": "…" }`.
struct Refusal(StatusCode, String);

type Answer = Result<Response, Refusal>;

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        (self.0, json(&serde_json::json!({ "error": self.1 }))).into_response()
    }
}

impl From<CommandError> for Refusal {
    fn from(error: CommandError) -> Self {
        let status = match error.code() {
            "NotFound" => StatusCode::NOT_FOUND,
            "InvalidPath" | "NotANote" => StatusCode::BAD_REQUEST,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self(status, error.to_string())
    }
}

impl From<rocky_core::Error> for Refusal {
    fn from(error: rocky_core::Error) -> Self {
        CommandError::from(error).into()
    }
}

fn refused(status: StatusCode, why: impl Into<String>) -> Refusal {
    Refusal(status, why.into())
}

fn json(value: &serde_json::Value) -> Response {
    let mut text = value.to_string();
    text.push('\n');
    ([(header::CONTENT_TYPE, "application/json")], text).into_response()
}

fn router(api: Arc<Api>) -> Router {
    Router::new()
        .route("/ask", post(ask))
        .route("/notes", get(notes))
        .route("/note", get(note))
        .route("/properties", get(properties))
        .fallback(async |uri: Uri| {
            let why = format!("There is no {} here.", uri.path());
            refused(StatusCode::NOT_FOUND, why)
        })
        .method_not_allowed_fallback(async |uri: Uri| {
            let method = if uri.path() == "/ask" { "POST" } else { "GET" };
            let why = format!("{} takes only {method}.", uri.path());
            refused(StatusCode::METHOD_NOT_ALLOWED, why)
        })
        .layer(from_fn_with_state(api.clone(), let_in))
        .with_state(api)
}

/// Lets a request of the script through, before anything of it is looked at.
async fn let_in(State(api): State<Arc<Api>>, request: Request, next: Next) -> Response {
    match api.check(request.uri(), request.headers()) {
        Ok(()) => next.run(request).await,
        Err(refusal) => refusal.into_response(),
    }
}

impl Api {
    fn check(&self, uri: &Uri, headers: &HeaderMap) -> Result<(), Refusal> {
        if headers.contains_key(header::ORIGIN) {
            return Err(refused(
                StatusCode::FORBIDDEN,
                "Web pages can't use this API.",
            ));
        }
        let only = |name| {
            let mut all = headers.get_all(name).iter();
            all.next().filter(|_| all.next().is_none())
        };
        // A proxy's request names its host in the address.
        if uri.authority().is_some()
            || only(header::HOST).is_none_or(|host| host.as_bytes() != self.address.as_bytes())
        {
            return Err(refused(
                StatusCode::FORBIDDEN,
                "The Host is not that of ROCKY_API_URL.",
            ));
        }
        let key =
            only(header::AUTHORIZATION).and_then(|given| given.as_bytes().strip_prefix(b"Bearer "));
        if key.is_none_or(|key| <[u8; 32]>::from(Sha256::digest(key)) != self.key) {
            return Err(refused(
                StatusCode::UNAUTHORIZED,
                "The request needs the header \"Authorization: Bearer\" with ROCKY_API_KEY.",
            ));
        }
        Ok(())
    }

    /// The script's vault, once it is the turn of `call`.
    async fn vault(&self, call: &str) -> Result<TurnGuard, Refusal> {
        let vault = self.host.vault.turn(call).await?;
        if vault.storage().root() != self.host.root {
            return Err(refused(
                StatusCode::GONE,
                "The vault of this script is no longer open.",
            ));
        }
        Ok(vault)
    }
}

async fn ask(State(api): State<Arc<Api>>, body: Body) -> Answer {
    let body = to_bytes(body, MOST_ASKED).await.map_err(|_| {
        let why = format!("The request has more than {MOST_ASKED} bytes.");
        refused(StatusCode::PAYLOAD_TOO_LARGE, why)
    })?;
    let question: Question = serde_json::from_slice(&body).map_err(|error| {
        let why = format!("The body is not a question as JSON: {error}.");
        refused(StatusCode::BAD_REQUEST, why)
    })?;
    question
        .check()
        .map_err(|why| refused(StatusCode::BAD_REQUEST, why))?;

    api.questions.waiting.fetch_add(1, Ordering::SeqCst);
    let keep_alive = api.keep_alive;
    let answer = Box::pin(async move {
        let _waits = OnDrop(|| {
            api.questions.waiting.fetch_sub(1, Ordering::SeqCst);
        });
        api.questions.ask(&api.host, question).await
    });
    // JSON may have space before it.
    let parts = futures_util::stream::unfold(Some(answer), move |waiting| async move {
        let mut answer = waiting?;
        tokio::select! {
            text = &mut answer => {
                let answer = serde_json::json!({ "answer": text });
                Some((Ok::<_, Infallible>(format!("{answer}\n")), None))
            }
            () = tokio::time::sleep(keep_alive) => Some((Ok(" ".to_owned()), Some(answer))),
        }
    });
    let headers = [(header::CONTENT_TYPE, "application/json")];
    Ok((headers, Body::from_stream(parts)).into_response())
}

async fn notes(State(api): State<Arc<Api>>) -> Answer {
    let notes = api.vault("listNotes").await?.notes_for_script();
    Ok(json(&serde_json::json!({ "notes": notes })))
}

#[derive(Deserialize)]
struct At {
    path: String,
}

/// The path that `/note` and `/properties` are asked for.
fn path_in(at: Result<Query<At>, QueryRejection>) -> Result<VaultPath, Refusal> {
    let Ok(Query(at)) = at else {
        return Err(refused(
            StatusCode::BAD_REQUEST,
            "Say which note, once: ?path=Folder/Note.md",
        ));
    };
    Ok(VaultPath::new(&at.path)?)
}

async fn note(State(api): State<Arc<Api>>, at: Result<Query<At>, QueryRejection>) -> Answer {
    let path = path_in(at)?;
    let text = api.vault("readNote").await?.read_note(&path).await?;
    Ok(json(&serde_json::json!({ "text": text })))
}

async fn properties(State(api): State<Arc<Api>>, at: Result<Query<At>, QueryRejection>) -> Answer {
    let path = path_in(at)?;
    let vault = api.vault("readProperties").await?;
    let header = vault.read_properties(&path).await?;
    if let Some(error) = header.error() {
        let why = format!("The properties of \"{path}\" can't be read: {error}.");
        return Err(refused(StatusCode::UNPROCESSABLE_ENTITY, why));
    }
    let properties = header.properties();
    Ok(json(&serde_json::json!({ "properties": properties })))
}
