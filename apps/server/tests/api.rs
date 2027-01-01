//! The server through its HTTP API: what a browser sees.

use std::path::Path;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use rocky_server::{Config, app, hash_password};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

const PASSWORD: &str = "correct horse battery staple";

/// A server on a vault folder holding `files`, with a web build to serve.
struct Server {
    router: Router,
    vault: TempDir,
    _web: TempDir,
    /// The session cookie, once signed in.
    cookie: Option<String>,
}

struct Reply {
    status: StatusCode,
    content_type: String,
    body: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("a JSON body")
    }

    fn text(&self) -> String {
        String::from_utf8(self.body.clone()).expect("a UTF-8 body")
    }
}

impl Server {
    async fn start(files: &[(&str, &str)]) -> Self {
        let vault = TempDir::new().unwrap();
        for (path, text) in files {
            write(vault.path(), path, text);
        }
        let web = TempDir::new().unwrap();
        write(
            web.path(),
            "index.html",
            "<!doctype html><html><head><title>Rocky</title></head><body></body></html>",
        );
        write(web.path(), "assets/app.js", "console.log('rocky')");
        let config = Config {
            vault: vault.path().to_owned(),
            web_dir: web.path().to_owned(),
            password_hash: hash_password(PASSWORD).unwrap(),
            secure_cookie: false,
        };
        Self {
            router: app(config).await.unwrap(),
            vault,
            _web: web,
            cookie: None,
        }
    }

    async fn signed_in(files: &[(&str, &str)]) -> Self {
        let mut server = Self::start(files).await;
        let reply = server.sign_in(PASSWORD).await;
        assert_eq!(reply.status, StatusCode::NO_CONTENT);
        server
    }

    async fn request(&mut self, method: &str, uri: &str, body: Option<Value>) -> Reply {
        let mut request = Request::builder().method(method).uri(uri);
        if let Some(cookie) = &self.cookie {
            request = request.header(header::COOKIE, cookie);
        }
        let request = match body {
            Some(body) => request
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string())),
            None => request.body(Body::empty()),
        }
        .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        if let Some(cookie) = response.headers().get(header::SET_COOKIE) {
            let cookie = cookie.to_str().unwrap();
            self.cookie = Some(cookie.split(';').next().unwrap().to_owned());
        }
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned())
            .unwrap_or_default();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Reply {
            status,
            content_type,
            body: body.to_vec(),
        }
    }

    /// The vault's name: its folder's.
    fn vault_name(&self) -> String {
        let name = self.vault.path().file_name().unwrap();
        name.to_string_lossy().into_owned()
    }

    async fn sign_in(&mut self, password: &str) -> Reply {
        self.request(
            "POST",
            "/api/session",
            Some(json!({ "password": password })),
        )
        .await
    }

    async fn call(&mut self, method: &str, args: Value) -> Reply {
        self.request("POST", &format!("/api/vault/{method}"), Some(args))
            .await
    }
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

#[tokio::test]
async fn the_vault_is_closed_to_anyone_not_signed_in() {
    let mut server = Server::start(&[("Ideas.typ", "= Ideas\n")]).await;

    let reply = server
        .call("readNote", json!({ "path": "Ideas.typ" }))
        .await;

    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
    assert_eq!(reply.json()["code"], "Unauthorized");
    let session = server.request("GET", "/api/session", None).await;
    assert_eq!(session.json(), json!({ "signedIn": false }));
}

#[tokio::test]
async fn a_wrong_password_signs_nobody_in() {
    let mut server = Server::start(&[]).await;

    let reply = server.sign_in("hunter2").await;

    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
    assert_eq!(reply.json()["message"], "Wrong password");
    let session = server.request("GET", "/api/session", None).await;
    assert_eq!(session.json(), json!({ "signedIn": false }));
}

#[tokio::test]
async fn signing_in_with_the_password_opens_the_vault_for_the_session() {
    let mut server = Server::signed_in(&[("Ideas.typ", "= Ideas\n")]).await;

    let session = server.request("GET", "/api/session", None).await;
    let note = server
        .call("readNote", json!({ "path": "Ideas.typ" }))
        .await;

    assert_eq!(session.json(), json!({ "signedIn": true }));
    assert_eq!(note.status, StatusCode::OK);
    assert_eq!(note.json(), "= Ideas\n");
}

/// The answer may come after the one that signed the browser in: it must not
/// take the new cookie away.
#[tokio::test]
async fn an_answer_to_an_unknown_session_leaves_the_cookie_alone() {
    let cookie = Server::signed_in(&[]).await.cookie;
    // Started again, a server does not know its sessions any more.
    let mut server = Server::start(&[]).await;

    for (method, uri) in [
        ("POST", "/api/vault/tree"),
        ("GET", "/api/vault/events"),
        ("GET", "/api/session"),
        ("GET", "/"),
    ] {
        server.cookie.clone_from(&cookie);
        server.request(method, uri, Some(json!({}))).await;
        assert_eq!(server.cookie, cookie, "{method} {uri}");
    }

    let wrong = server.sign_in("hunter2").await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    assert_eq!(server.cookie, cookie);

    assert_eq!(
        server.sign_in(PASSWORD).await.status,
        StatusCode::NO_CONTENT
    );
    assert_ne!(server.cookie, cookie);
    assert_eq!(server.call("tree", json!({})).await.status, StatusCode::OK);
}

#[tokio::test]
async fn signing_out_ends_the_session() {
    let mut server = Server::signed_in(&[("Ideas.typ", "= Ideas\n")]).await;

    let out = server.request("DELETE", "/api/session", None).await;
    let note = server
        .call("readNote", json!({ "path": "Ideas.typ" }))
        .await;

    assert_eq!(out.status, StatusCode::NO_CONTENT);
    assert_eq!(server.cookie.as_deref(), Some("rocky.sid="));
    assert_eq!(note.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_server_lists_its_vault_and_opens_it() {
    let mut server = Server::signed_in(&[]).await;
    let vault = json!({ "kind": "server", "name": server.vault_name() });

    let recent = server.call("recentVaults", json!({})).await;
    let opened = server.call("openVault", json!({ "vault": vault })).await;
    let elsewhere = server
        .call(
            "openVault",
            json!({ "vault": { "kind": "folder", "path": "/etc" } }),
        )
        .await;

    assert_eq!(recent.json(), json!([vault]));
    assert_eq!(opened.status, StatusCode::OK);
    assert_eq!(elsewhere.status, StatusCode::BAD_REQUEST);
    assert_eq!(elsewhere.json()["code"], "InvalidPath");
}

#[tokio::test]
async fn the_tree_shows_the_vault_folder() {
    let mut server = Server::signed_in(&[
        ("Ideas.typ", "= Ideas\n"),
        ("Projects/Rocky.typ", "= Rocky\n"),
        ("Projects/plan.pdf", "%PDF-1.7"),
    ])
    .await;

    let tree = server.call("tree", json!({})).await.json()["whole"].take();

    let children = |node: &Value| -> Vec<String> {
        node["children"]
            .as_array()
            .unwrap()
            .iter()
            .map(|child| {
                format!(
                    "{} {}",
                    child["kind"].as_str().unwrap_or("file"),
                    child["name"].as_str().unwrap()
                )
            })
            .collect()
    };
    assert_eq!(children(&tree), ["folder Projects", "note Ideas.typ"]);
    assert_eq!(
        children(&tree["children"][0]),
        ["file plan.pdf", "note Rocky.typ"]
    );
}

#[tokio::test]
async fn removing_a_clone_over_http_leaves_the_note() {
    let note = "/*---\ntitle: Shared\n---*/\nBody";
    let mut server = Server::signed_in(&[
        ("Shared.typ", note),
        ("Plain/.rocky.json", r#"{"items":["/Shared.typ"]}"#),
        ("Plain/Plain.typ", "Plain"),
    ])
    .await;

    let before = server.call("tree", json!({})).await.json()["whole"].take();
    let plain = &before["children"][0];
    assert_eq!(plain["name"], "Plain");
    assert_eq!(plain["children"][0]["path"], "Shared.typ");
    assert_eq!(plain["children"][0]["clone"], true);
    assert_eq!(plain["children"][0]["cloneParent"], "Plain");

    let removed = server
        .call(
            "removeClone",
            json!({ "path": "Shared.typ", "parent": "Plain" }),
        )
        .await;

    assert_eq!(removed.status, StatusCode::OK);
    let text = std::fs::read_to_string(server.vault.path().join("Shared.typ")).unwrap();
    assert_eq!(text, note);
    let after = server.call("tree", json!({})).await.json()["whole"].take();
    assert_eq!(after["children"][0]["children"], Value::Null);
}

#[tokio::test]
async fn a_file_is_shown_in_another_folder_over_http() {
    let mut server = Server::signed_in(&[("Shared.typ", "Body"), ("Plain.typ", "Plain")]).await;

    let added = server
        .call(
            "addClone",
            json!({ "path": "Shared.typ", "place": "Plain.typ" }),
        )
        .await;

    assert_eq!(added.status, StatusCode::OK);
    assert_eq!(added.json()["parent"], "Plain/Plain.typ");
    let settings = std::fs::read_to_string(server.vault.path().join("Plain/.rocky.json")).unwrap();
    assert!(settings.contains("\"/Shared.typ\""));
    // A folder in itself is refused.
    let refused = server
        .call("addClone", json!({ "path": "Plain", "place": "Plain" }))
        .await;
    assert_ne!(refused.status, StatusCode::OK);
}

#[tokio::test]
async fn search_returns_matching_notes_with_context() {
    let mut server = Server::signed_in(&[
        ("Ideas.typ", "nothing relevant\n"),
        (
            "Work/Plan.typ",
            "= Plan\nFirst milestone\nThe MILESTONE ships Friday\n",
        ),
    ])
    .await;

    let found = server.call("search", json!({ "query": "milestone" })).await;

    assert_eq!(found.status, StatusCode::OK);
    assert_eq!(
        found.json(),
        json!([{
            "path": "Work/Plan.typ",
            "matches": [
                { "line": 2, "context": "First milestone" },
                { "line": 3, "context": "The MILESTONE ships Friday" }
            ]
        }])
    );
}

#[tokio::test]
async fn file_text_a_plugin_extracts_is_kept_and_found_by_search() {
    let mut server = Server::signed_in(&[("Papers/One.pdf", "%PDF one")]).await;

    let pending = server
        .call("pendingText", json!({ "documentType": "pdf" }))
        .await;
    let hash = server
        .call("contentHash", json!({ "path": "Papers/One.pdf" }))
        .await
        .json();
    let set = server
        .call(
            "setText",
            json!({ "path": "Papers/One.pdf", "pages": ["intro", "a quantum leap"], "hash": hash }),
        )
        .await;
    let found = server.call("search", json!({ "query": "quantum" })).await;
    let after = server
        .call("pendingText", json!({ "documentType": "pdf" }))
        .await;
    let missing = server
        .call(
            "setText",
            json!({ "path": "Nope.pdf", "pages": [], "hash": "" }),
        )
        .await;
    let cleared = server
        .call("clearText", json!({ "documentType": "pdf" }))
        .await;
    let gone = server.call("search", json!({ "query": "quantum" })).await;

    assert_eq!(pending.json(), json!(["Papers/One.pdf"]));
    assert_eq!(set.status, StatusCode::OK);
    assert_eq!(
        found.json(),
        json!([{
            "path": "Papers/One.pdf",
            "matches": [{ "line": 1, "page": 2, "context": "a quantum leap" }]
        }])
    );
    assert_eq!(after.json(), json!([]));
    assert_eq!(missing.json()["code"], "NotFound");
    assert_eq!(cleared.status, StatusCode::OK);
    assert_eq!(gone.json(), json!([]));
}

#[tokio::test]
async fn deletes_use_the_fallback_trash_and_restore_to_their_original_path() {
    let mut server = Server::signed_in(&[("Projects/Ideas.typ", "= Ideas\n")]).await;

    let deleted = server
        .call("trash", json!({ "path": "Projects/Ideas.typ" }))
        .await;
    let listed = server.call("trashed", json!({})).await;

    assert_eq!(deleted.status, StatusCode::OK);
    assert_eq!(
        listed.json(),
        json!({
            "system": false,
            "entries": [{
                "path": ".rocky/trash/Projects/Ideas.typ",
                "original": "Projects/Ideas.typ",
                "kind": "note"
            }]
        })
    );
    assert!(!server.vault.path().join("Projects/Ideas.typ").exists());
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join(".rocky/trash/Projects/Ideas.typ"))
            .unwrap(),
        "= Ideas\n"
    );

    let restored = server
        .call(
            "restore",
            json!({ "path": ".rocky/trash/Projects/Ideas.typ" }),
        )
        .await;

    assert_eq!(restored.json(), "Projects/Ideas.typ");
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join("Projects/Ideas.typ")).unwrap(),
        "= Ideas\n"
    );
    assert_eq!(
        server.call("trashed", json!({})).await.json()["entries"],
        json!([])
    );
}

#[tokio::test]
async fn saved_notes_reach_the_vault_folder() {
    let mut server = Server::signed_in(&[("Ideas.typ", "= Ideas\n")]).await;

    let saved = server
        .call(
            "writeNote",
            json!({ "path": "Ideas.typ", "text": "= Ideas\n\nEdited.\n" }),
        )
        .await;

    assert_eq!(saved.status, StatusCode::OK);
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join("Ideas.typ")).unwrap(),
        "= Ideas\n\nEdited.\n"
    );
}

#[tokio::test]
async fn saved_files_reach_the_vault_folder_and_missing_ones_are_refused() {
    let mut server = Server::signed_in(&[("main.rs", "fn main() {}\n")]).await;

    let saved = server
        .call(
            "writeFile",
            json!({ "path": "main.rs", "text": "fn main() { run() }\n" }),
        )
        .await;

    assert_eq!(saved.status, StatusCode::OK);
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join("main.rs")).unwrap(),
        "fn main() { run() }\n"
    );
    let missing = server
        .call("writeFile", json!({ "path": "gone.rs", "text": "x" }))
        .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert!(!server.vault.path().join("gone.rs").exists());
}

#[tokio::test]
async fn a_saved_file_keeps_its_byte_order_mark() {
    let files = ["Ideas.typ", "main.rs"];
    let mut server = Server::signed_in(&files.map(|file| (file, "\u{feff}one"))).await;

    let read = server
        .call("readNote", json!({ "path": "Ideas.typ" }))
        .await;
    for (method, path) in ["writeNote", "writeFile"].iter().zip(files) {
        server
            .call(method, json!({ "path": path, "text": "two" }))
            .await;
    }

    assert_eq!(read.json(), json!("one"));
    for file in files {
        let saved = std::fs::read_to_string(server.vault.path().join(file)).unwrap();
        assert_eq!(saved, "\u{feff}two", "{file}");
    }
}

#[tokio::test]
async fn a_files_bytes_are_saved_from_base64_and_missing_files_are_refused() {
    let mut server = Server::signed_in(&[("Budget.xlsx", "")]).await;

    // "PK", then bytes that are not UTF-8.
    let saved = server
        .call(
            "writeFileBytes",
            json!({ "path": "Budget.xlsx", "bytes": "UEv/AA==" }),
        )
        .await;
    let missing = server
        .call(
            "writeFileBytes",
            json!({ "path": "Gone.xlsx", "bytes": "UEv/AA==" }),
        )
        .await;
    let garbled = server
        .call(
            "writeFileBytes",
            json!({ "path": "Budget.xlsx", "bytes": "not base64!" }),
        )
        .await;

    assert_eq!(saved.status, StatusCode::OK);
    assert_eq!(
        std::fs::read(server.vault.path().join("Budget.xlsx")).unwrap(),
        [0x50, 0x4b, 0xff, 0x00]
    );
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(garbled.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_plugin_file_is_created_in_the_vault_folder_and_never_over_another() {
    let mut server = Server::signed_in(&[("Work/Plan.typ", "= Plan\n")]).await;

    let created = server
        .call(
            "createFile",
            json!({ "folder": "Work", "name": "Sketch.excalidraw", "text": "{}" }),
        )
        .await;
    let taken = server
        .call(
            "createFile",
            json!({ "folder": "Work", "name": "Sketch.excalidraw", "text": "{\"a\":1}" }),
        )
        .await;

    assert_eq!(created.json(), "Work/Sketch.excalidraw");
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join("Work/Sketch.excalidraw")).unwrap(),
        "{}"
    );
    assert_eq!(taken.json()["code"], "AlreadyExists");
}

#[tokio::test]
async fn a_file_is_copied_next_to_it() {
    let mut server = Server::signed_in(&[("Work/Data.bin", "\0\r\n")]).await;

    let copied = server
        .call("copyFile", json!({ "path": "Work/Data.bin" }))
        .await;
    let missing = server
        .call("copyFile", json!({ "path": "Missing.bin" }))
        .await;

    assert_eq!(copied.json(), "Work/Data 1.bin");
    assert_eq!(
        std::fs::read(server.vault.path().join("Work/Data 1.bin")).unwrap(),
        b"\0\r\n"
    );
    assert_eq!(missing.json()["code"], "NotFound");
}

#[tokio::test]
async fn a_file_is_made_from_a_template() {
    let mut server = Server::signed_in(&[
        ("Templates/Day.typ", "= {{ title }}, {{ now }}"),
        ("Templates/Bad.typ", "\n{{ author }}"),
    ])
    .await;
    let args = |template: &str| {
        let now = "2026-03-07T14:05:09";
        json!({ "template": template, "folder": "Templates", "name": "Mon", "now": now })
    };

    let bad = server
        .call("createFromTemplate", args("Templates/Bad.typ"))
        .await;
    let made = server
        .call("createFromTemplate", args("Templates/Day.typ"))
        .await;

    assert_eq!(bad.json()["code"], "InvalidTemplate");
    assert!(bad.json()["message"].as_str().unwrap().contains("line 2"));
    assert_eq!(made.json(), json!({ "path": "Templates/Mon.typ" }));
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join("Templates/Mon.typ")).unwrap(),
        "= Mon, 2026-03-07T14:05:09"
    );
}

#[tokio::test]
async fn a_template_is_put_in_a_note_that_is_being_edited() {
    let mut server = Server::signed_in(&[(
        "Templates/Day.md",
        "---\na: 1\n---\n{{ title }}{{ cursor }}!",
    )])
    .await;
    let note = json!({ "name": "Mon", "text": "é b", "from": 2, "to": 3 });
    let args =
        json!({ "template": "Templates/Day.md", "note": note, "now": "2026-03-07T14:05:09" });

    let insertion = server.call("insertTemplate", args).await;

    assert_eq!(
        insertion.json(),
        json!({
            "changes": [
                { "from": 0, "to": 0, "insert": "---\na: 1\n---\n" },
                { "from": 2, "to": 3, "insert": "Mon!" },
            ],
            "cursor": 18,
        })
    );
}

#[tokio::test]
async fn a_note_is_created_in_the_default_or_the_named_note_type() {
    let mut server = Server::signed_in(&[(
        ".rocky/settings.json",
        r#"{ "enabledPlugins": ["markdown"], "defaultNoteType": "markdown" }"#,
    )])
    .await;

    let default = server
        .call("createNote", json!({ "folder": "", "name": "A" }))
        .await;
    let typst = server
        .call(
            "createNote",
            json!({ "folder": "", "name": "B", "documentType": "typst" }),
        )
        .await;
    let unknown = server
        .call(
            "createNote",
            json!({ "folder": "", "name": "C", "documentType": "nope" }),
        )
        .await;

    assert_eq!(default.json(), "A.md");
    assert_eq!(typst.json(), "B.typ");
    assert_eq!(unknown.json()["code"], "UnknownNoteType");
}

#[tokio::test]
async fn notes_and_folders_are_created_and_renamed() {
    let mut server = Server::signed_in(&[]).await;

    let folder = server
        .call("createFolder", json!({ "folder": "", "name": "Projects" }))
        .await;
    let note = server
        .call(
            "createNote",
            json!({ "folder": "Projects", "name": "Plan" }),
        )
        .await;
    let renamed = server
        .call(
            "rename",
            json!({ "path": "Projects/Plan.typ", "name": "Roadmap" }),
        )
        .await;
    let refused = server
        .call("createNote", json!({ "folder": "", "name": "a#b" }))
        .await;
    let taken = server
        .call("createFolder", json!({ "folder": "", "name": "Projects" }))
        .await;

    assert_eq!(folder.json(), "Projects");
    assert_eq!(note.json(), "Projects/Plan.typ");
    assert_eq!(renamed.json(), "Projects/Roadmap.typ");
    assert!(server.vault.path().join("Projects/Roadmap.typ").is_file());
    assert_eq!(refused.json()["code"], "InvalidName");
    assert_eq!(taken.json()["code"], "AlreadyExists");
}

#[tokio::test]
async fn notes_and_folders_move_into_another_folder() {
    let mut server = Server::signed_in(&[
        ("Work/Ideas.typ", "= Ideas\n"),
        ("Archive/Seed.typ", ""),
        ("Projects/Projects.typ", "= Projects\n"),
        ("Projects/Rocky.typ", "= Rocky\n"),
        ("Shelf/Rocky.typ", "= Rocky on the shelf\n"),
    ])
    .await;

    let moved_note = server
        .call(
            "moveTo",
            json!({ "path": "Work/Ideas.typ", "folder": "Archive" }),
        )
        .await;
    let moved_folder = server
        .call(
            "moveTo",
            json!({ "path": "Projects/Projects.typ", "folder": "Work" }),
        )
        .await;
    let collision = server
        .call(
            "moveTo",
            json!({ "path": "Work/Projects/Rocky.typ", "folder": "Shelf" }),
        )
        .await;

    assert_eq!(moved_note.json(), "Archive/Ideas.typ");
    assert!(server.vault.path().join("Archive/Ideas.typ").is_file());
    // Moving a folder note moves its folder, pair and all.
    assert_eq!(moved_folder.json(), "Work/Projects/Projects.typ");
    assert!(
        server
            .vault
            .path()
            .join("Work/Projects/Projects.typ")
            .is_file()
    );
    assert!(
        server
            .vault
            .path()
            .join("Work/Projects/Rocky.typ")
            .is_file()
    );
    // Moving onto a taken path is refused, leaving the entry where it was.
    assert_eq!(collision.json()["code"], "AlreadyExists");
    assert!(
        server
            .vault
            .path()
            .join("Work/Projects/Rocky.typ")
            .is_file()
    );
}

#[tokio::test]
async fn failed_calls_say_why_as_the_client_codes_them() {
    let mut server = Server::signed_in(&[("plan.pdf", "%PDF-1.7")]).await;

    let missing = server
        .call("readNote", json!({ "path": "Nowhere.typ" }))
        .await;
    let not_a_note = server.call("readNote", json!({ "path": "plan.pdf" })).await;
    let outside = server
        .call("readNote", json!({ "path": "../secret.typ" }))
        .await;

    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(missing.json()["code"], "NotFound");
    assert_eq!(not_a_note.json()["code"], "NotANote");
    assert_eq!(outside.json()["code"], "InvalidPath");
}

#[tokio::test]
async fn properties_are_read_and_written_as_the_client_types_them() {
    let mut server = Server::signed_in(&[]).await;

    let read = server
        .call(
            "readProperties",
            json!({ "text": "/*---\ntitle: Café\n---*/\n= Body\n" }),
        )
        .await;
    let written = server
        .call(
            "writeProperties",
            json!({ "text": "= Body\n", "properties": [{ "key": "title", "value": "Plans" }] }),
        )
        .await;
    let unclosed = server
        .call(
            "writeProperties",
            json!({ "text": "/*---\ntitle: x\n", "properties": [] }),
        )
        .await;

    let read = read.json();
    assert_eq!(
        read["properties"],
        json!([{ "key": "title", "value": "Café" }])
    );
    assert_eq!(read["title"], "Café");
    assert_eq!(read["error"], Value::Null);
    let written = written.json();
    let written = written.as_str().unwrap();
    assert!(written.contains("title: Plans"));
    assert!(written.ends_with("= Body\n"));
    assert_eq!(unclosed.json()["code"], "InvalidProperties");
}

#[tokio::test]
async fn reopening_the_vault_picks_up_changes_made_on_disk() {
    let mut server = Server::signed_in(&[]).await;
    write(server.vault.path(), "Later.typ", "= Later\n");
    let vault = json!({ "kind": "server", "name": server.vault_name() });

    server.call("openVault", json!({ "vault": vault })).await;
    let tree = server.call("tree", json!({})).await.json()["whole"].take();

    assert_eq!(tree["children"][0]["name"], "Later.typ");
}

#[tokio::test]
async fn the_server_serves_the_web_app_marked_as_served_by_it() {
    let mut server = Server::start(&[]).await;

    let index = server.request("GET", "/", None).await;
    let deep = server.request("GET", "/some/route", None).await;
    let asset = server.request("GET", "/assets/app.js", None).await;

    assert_eq!(index.status, StatusCode::OK);
    assert!(index.content_type.starts_with("text/html"));
    assert!(
        index
            .text()
            .contains(r#"<meta name="rocky-server" content=""></head>"#)
    );
    assert!(deep.text().contains("rocky-server"));
    assert_eq!(asset.text(), "console.log('rocky')");
    assert!(asset.content_type.contains("javascript"));
}

#[tokio::test]
async fn unknown_api_paths_are_not_found() {
    let mut server = Server::signed_in(&[]).await;

    let reply = server
        .request("POST", "/api/vault/format", Some(json!({})))
        .await;

    assert_eq!(reply.status, StatusCode::NOT_FOUND);
    assert_eq!(reply.json()["code"], "Unknown");
}

#[tokio::test]
async fn rename_plans_link_rewrites_and_applying_them_rewrites_the_links() {
    let mut server = Server::signed_in(&[
        ("Home.typ", "#link(\"Ideas\")[link]\n"),
        ("Ideas.typ", "= Ideas\n"),
    ])
    .await;

    let planned = server
        .call(
            "renameRewrites",
            json!({ "path": "Ideas.typ", "name": "Thoughts" }),
        )
        .await;

    assert_eq!(
        planned.json(),
        json!([{
            "note": "Home.typ",
            "from": 7,
            "to": 12,
            "oldTarget": "Ideas",
            "newTarget": "Thoughts"
        }])
    );

    let applied = server
        .call("applyLinkRewrites", json!({ "rewrites": planned.json() }))
        .await;

    assert_eq!(applied.status, StatusCode::OK);
    let read = server.call("readNote", json!({ "path": "Home.typ" })).await;
    assert_eq!(read.json(), "#link(\"Thoughts\")[link]\n");
}

#[tokio::test]
async fn move_plans_link_rewrites_and_applying_them_rewrites_the_links() {
    let mut server = Server::signed_in(&[
        (".rocky/settings.json", "{ \"linkTarget\": \"vault-root\" }"),
        ("Home.typ", "#link(\"/Work/Note.typ\")[link]\n"),
        ("Work/Note.typ", "= Note\n"),
    ])
    .await;
    server
        .call("createFolder", json!({ "folder": "", "name": "B" }))
        .await;

    let planned = server
        .call(
            "moveRewrites",
            json!({ "path": "Work/Note.typ", "folder": "B" }),
        )
        .await;

    assert_eq!(
        planned.json(),
        json!([{
            "note": "Home.typ",
            "from": 7,
            "to": 21,
            "oldTarget": "/Work/Note.typ",
            "newTarget": "/B/Note.typ"
        }])
    );

    let applied = server
        .call("applyLinkRewrites", json!({ "rewrites": planned.json() }))
        .await;

    assert_eq!(applied.status, StatusCode::OK);
    let moved = server
        .call("moveTo", json!({ "path": "Work/Note.typ", "folder": "B" }))
        .await;
    assert_eq!(moved.json(), "B/Note.typ");
    let read = server.call("readNote", json!({ "path": "Home.typ" })).await;
    assert_eq!(read.json(), "#link(\"/B/Note.typ\")[link]\n");
}

#[tokio::test]
async fn a_vault_with_nothing_it_may_not_read_says_so() {
    let mut server = Server::signed_in(&[("Ideas.typ", "")]).await;
    let unreadable = server.call("unreadable", json!({})).await;
    assert_eq!(unreadable.json(), json!([]));
}

#[tokio::test]
async fn links_in_spreadsheets_are_listed_and_follow_a_rename() {
    let mut server = Server::signed_in(&[
        ("Ideas.typ", ""),
        ("Costs.csv", "Tea;[[Ideas]]\r\n"),
        ("Pay.xlsx", "not a workbook"),
    ])
    .await;

    let cells = server
        .call("sheetBacklinks", json!({ "path": "Ideas.typ" }))
        .await;
    assert_eq!(
        cells.json(),
        json!([{ "path": "Costs.csv", "sheet": null, "cell": "B1" }])
    );
    let unread = server.call("unreadLinks", json!({})).await;
    assert_eq!(
        unread.json(),
        json!([{ "path": "Pay.xlsx", "reason": "is damaged, or is not a workbook" }])
    );

    let planned = server
        .call(
            "renameRewrites",
            json!({ "path": "Ideas.typ", "name": "Plans" }),
        )
        .await;
    server
        .call("rename", json!({ "path": "Ideas.typ", "name": "Plans" }))
        .await;
    server
        .call("applyLinkRewrites", json!({ "rewrites": planned.json() }))
        .await;
    let file = server
        .call("readFile", json!({ "path": "Costs.csv" }))
        .await;
    assert_eq!(file.text(), "Tea;[[Plans]]\r\n");
}

#[tokio::test]
async fn used_by_lists_the_notes_that_embed_a_path_directly() {
    let mut server = Server::signed_in(&[
        ("Home.typ", "#import \"/lib/base.typ\": *\n#include \"parts/intro.typ\"\n#image(\"assets/logo.png\")\n"),
        ("lib/base.typ", "= Base\n"),
        ("parts/intro.typ", "= Intro\n"),
        ("assets/logo.png", ""),
    ])
    .await;

    let used_by = server
        .call("usedBy", json!({ "path": "lib/base.typ" }))
        .await;
    assert_eq!(used_by.json(), json!(["Home.typ"]));

    let none = server
        .call("usedBy", json!({ "path": "Nowhere.typ" }))
        .await;
    assert_eq!(none.json(), json!([]));
}

#[tokio::test]
async fn dependents_lists_every_note_that_depends_on_a_path() {
    let mut server = Server::signed_in(&[
        ("A.typ", "#import \"B.typ\"\n"),
        ("B.typ", "#import \"C.typ\"\n"),
        ("C.typ", "= C\n"),
    ])
    .await;

    // A imports B imports C: editing C invalidates both B and A.
    let dependents = server.call("dependents", json!({ "path": "C.typ" })).await;
    assert_eq!(dependents.json(), json!(["A.typ", "B.typ"]));

    let direct = server.call("dependents", json!({ "path": "B.typ" })).await;
    assert_eq!(direct.json(), json!(["A.typ"]));
}

#[tokio::test]
async fn read_file_answers_raw_bytes_and_a_404_for_a_missing_path() {
    let mut server = Server::signed_in(&[("Ideas.typ", "= Ideas\n")]).await;

    let read = server
        .call("readFile", json!({ "path": "Ideas.typ" }))
        .await;
    assert_eq!(read.status, StatusCode::OK);
    assert!(read.content_type.starts_with("application/octet-stream"));
    assert_eq!(read.body, b"= Ideas\n");

    let missing = server
        .call("readFile", json!({ "path": "Nowhere.typ" }))
        .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(missing.json()["code"], json!("NotFound"));
}

#[tokio::test]
async fn a_property_has_the_type_chosen_for_it_until_it_is_automatic_again() {
    let mut server = Server::signed_in(&[("A.typ", "/*---\ndue: 2026-12-30\n---*/\n")]).await;
    for (chosen, expected) in [
        (
            json!("text"),
            json!([{ "key": "due", "notes": 1, "chosen": "text", "used": "date" }]),
        ),
        (
            Value::Null,
            json!([{ "key": "due", "notes": 1, "used": "date" }]),
        ),
    ] {
        let args = json!({ "key": "due", "type": chosen });
        let set = server.call("setPropertyType", args).await;
        assert_eq!(set.status, StatusCode::OK);
        let types = server.call("propertyTypes", json!({})).await;
        assert_eq!(types.json(), expected);
    }
}

#[tokio::test]
async fn a_property_is_hidden_until_it_is_shown_again() {
    let mut server = Server::signed_in(&[]).await;
    for (hidden, expected) in [
        (
            json!("empty"),
            json!([{ "key": "tags", "notes": 0, "hidden": "empty" }]),
        ),
        (Value::Null, json!([])),
    ] {
        let args = json!({ "key": "tags", "hidden": hidden });
        let set = server.call("setPropertyHidden", args).await;
        assert_eq!(set.status, StatusCode::OK);
        let types = server.call("propertyTypes", json!({})).await;
        assert_eq!(types.json(), expected);
    }
}

#[tokio::test]
async fn words_are_added_to_the_vaults_spelling_and_removed() {
    let mut server = Server::signed_in(&[(".rocky/dictionary.txt", "one\n")]).await;
    for (method, word, expected) in [
        ("addWord", "Rocky", json!(["Rocky", "one"])),
        ("removeWord", "one", json!(["Rocky"])),
    ] {
        let done = server.call(method, json!({ "word": word })).await;
        assert_eq!(done.status, StatusCode::OK);
        let words = server.call("readDictionary", json!({})).await;
        assert_eq!(words.json(), expected);
    }
    let refused = server.call("addWord", json!({ "word": "two words" })).await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_folder_is_given_settings_and_new_notes_start_from_its_template() {
    let mut server = Server::signed_in(&[
        ("Work/Sub/A.typ", ""),
        ("Templates/T.typ", "= {{ title }}\n"),
    ])
    .await;
    let changes = json!({ "title": "Mine", "open": true, "templates": { "typst": "/Templates/T.typ", "markdown": false } });
    let args = json!({ "folder": "Work", "changes": changes });
    let set = server.call("changeFolderSettings", args).await;
    assert_eq!(set.status, StatusCode::OK);

    let own = server
        .call("folderSettings", json!({ "folder": "Work" }))
        .await;
    assert_eq!(
        own.json(),
        json!({ "settings": changes, "inherited": {}, "items": [{ "path": "Sub" }] })
    );
    let inside = server
        .call("folderSettings", json!({ "folder": "Work/Sub" }))
        .await;
    assert_eq!(
        inside.json()["inherited"],
        json!({
            "typst": { "template": "/Templates/T.typ", "folder": "Work" },
            "markdown": { "template": false, "folder": "Work" },
        })
    );
    let args = json!({ "place": "Work/Sub/A.typ", "documentType": "typst" });
    let template = server.call("newNoteTemplate", args).await;
    assert_eq!(template.json(), json!("Templates/T.typ"));

    let args = json!({ "parent": "Work/Sub/A.typ", "name": "Kid", "template": "Templates/T.typ", "now": "2026-12-24T14:30:05" });
    let child = server.call("createChildNote", args).await;
    assert_eq!(child.json()["path"], "Work/Sub/A/Kid.typ");
    let text = std::fs::read_to_string(server.vault.path().join("Work/Sub/A/Kid.typ")).unwrap();
    assert_eq!(text, "= Kid\n");
}

#[tokio::test]
async fn the_layout_is_saved_in_its_own_file_and_read_back() {
    let settings = "{ \"snippets\": [\"wide.css\"] }";
    let mut server = Server::signed_in(&[(".rocky/settings.json", settings)]).await;

    let before = server.call("readLayout", json!({})).await;
    assert_eq!(before.status, StatusCode::OK);
    assert_eq!(before.json(), Value::Null);

    let saved = server
        .call("writeLayout", json!({ "layout": "{\"version\":1}" }))
        .await;
    assert_eq!(saved.status, StatusCode::OK);

    let after = server.call("readLayout", json!({})).await;
    assert_eq!(after.json(), json!("{\"version\":1}"));
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join(".rocky/layout.json")).unwrap(),
        "{\"version\":1}"
    );
    assert_eq!(
        std::fs::read_to_string(server.vault.path().join(".rocky/settings.json")).unwrap(),
        settings
    );
}

#[tokio::test]
async fn a_vault_has_settings_once_they_are_saved() {
    let mut server = Server::signed_in(&[("Ideas.typ", "= Ideas\n")]).await;

    let before = server.call("hasSettings", json!({})).await;
    assert_eq!(before.status, StatusCode::OK);
    assert_eq!(before.json(), json!(false));

    let read = server.call("readSettings", json!({})).await;
    let saved = server
        .call("writeSettings", json!({ "settings": read.json() }))
        .await;
    assert_eq!(saved.status, StatusCode::OK);

    let after = server.call("hasSettings", json!({})).await;
    assert_eq!(after.json(), json!(true));
}

#[tokio::test]
async fn third_party_plugin_files_are_served_only_once_the_vault_allows_them() {
    let mut server = Server::signed_in(&[
        (".rocky/plugins/hello/rocky-plugin.json", "{}"),
        (".rocky/plugins/hello/index.html", "<p>hi</p>"),
    ])
    .await;

    let before = server.call("listPlugins", json!({})).await;
    assert_eq!(before.json(), json!([]));

    let mut settings = server.call("readSettings", json!({})).await.json();
    settings["allowThirdPartyPlugins"] = json!(true);
    let saved = server
        .call("writeSettings", json!({ "settings": settings }))
        .await;
    assert_eq!(saved.status, StatusCode::OK);

    let listed = server.call("listPlugins", json!({})).await;
    assert_eq!(listed.json(), json!([{ "id": "hello", "manifest": "{}" }]));
    let read = server
        .call(
            "readPluginFile",
            json!({ "id": "hello", "path": "index.html" }),
        )
        .await;
    assert_eq!(read.json(), json!("<p>hi</p>"));
    let escaped = server
        .call(
            "readPluginFile",
            json!({ "id": "hello", "path": "../../settings.json" }),
        )
        .await;
    assert_eq!(escaped.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_first_child_comes_with_the_rewrites_of_its_parents_links() {
    let mut server = Server::signed_in(&[
        ("Home.typ", "#link(\"/Work/Hub.typ\")[link]\n"),
        ("Work/Hub.typ", ""),
    ])
    .await;

    let child = server
        .call(
            "createChildNote",
            json!({ "parent": "Work/Hub.typ", "name": "Kid" }),
        )
        .await
        .json();

    assert_eq!(
        child,
        json!({
            "path": "Work/Hub/Kid.typ",
            "parent": "Work/Hub/Hub.typ",
            "rewrites": [{
                "note": "Home.typ",
                "from": 7,
                "to": 20,
                "oldTarget": "/Work/Hub.typ",
                "newTarget": "Hub"
            }]
        })
    );
    let applied = server
        .call(
            "applyLinkRewrites",
            json!({ "rewrites": child["rewrites"] }),
        )
        .await;
    assert_eq!(applied.status, StatusCode::OK);
    let home = std::fs::read_to_string(server.vault.path().join("Home.typ")).unwrap();
    assert_eq!(home, "#link(\"Hub\")[link]\n");
}

#[tokio::test]
async fn an_obsidian_drawing_is_converted() {
    let original = "---\nexcalidraw-plugin: parsed\n---\n";
    let mut server = Server::signed_in(&[
        (
            ".rocky/settings.json",
            "{\"enabledPlugins\":[\"markdown\",\"excalidraw\"]}",
        ),
        ("Plan.md", original),
        ("Uses.md", "[plan](Plan.md#roof)\n"),
    ])
    .await;
    let drawing = "{\"type\":\"excalidraw\",\"elements\":[]}";
    let planned = server
        .call(
            "drawingConversion",
            json!({ "path": "Plan.md", "drawing": drawing }),
        )
        .await
        .json();
    assert_eq!(
        planned,
        json!({
            "path": "Plan.excalidraw",
            "rewrites": [{
                "note": "Uses.md",
                "from": 7,
                "to": 19,
                "oldTarget": "Plan.md#roof",
                "newTarget": "Plan.excalidraw#roof"
            }],
            "parts": [{ "note": "Uses.md", "target": "Plan.md#roof" }]
        })
    );
    let hash = server
        .call("contentHash", json!({ "path": "Plan.md" }))
        .await
        .json();
    let refused = server
        .call(
            "convertDrawing",
            json!({ "path": "Plan.md", "hash": "0", "drawing": drawing }),
        )
        .await;
    assert_ne!(refused.status, StatusCode::OK);
    let made = server
        .call(
            "convertDrawing",
            json!({ "path": "Plan.md", "hash": hash, "drawing": drawing }),
        )
        .await
        .json();
    assert_eq!(made, json!("Plan.excalidraw"));
    let read = |at: &str| std::fs::read_to_string(server.vault.path().join(at)).ok();
    assert_eq!(read("Plan.excalidraw").as_deref(), Some(drawing));
    assert_eq!(
        read("Uses.md").as_deref(),
        Some("[plan](Plan.excalidraw#roof)\n")
    );
    assert_eq!(read("Plan.md"), None);
    assert_eq!(read(".rocky/trash/Plan.md").as_deref(), Some(original));
}

/// Text of more than axum's own limit of 2 MB: a drawing with pictures, a
/// large JSON file, the text of a long PDF.
#[tokio::test]
async fn text_of_a_few_megabytes_is_saved() {
    let mut server = Server::signed_in(&[("Data.json", "{}"), ("Note.typ", "")]).await;
    let text = "0123456789abcde\n".repeat(3 * 65536);

    for (method, args) in [
        ("writeFile", json!({ "path": "Data.json", "text": text })),
        ("writeNote", json!({ "path": "Note.typ", "text": text })),
        (
            "createFile",
            json!({ "folder": "", "name": "New.json", "text": text }),
        ),
    ] {
        let reply = server.call(method, args).await;
        assert_eq!(reply.status, StatusCode::OK, "{method}: {}", reply.text());
    }
    for path in ["Data.json", "Note.typ", "New.json"] {
        let saved = std::fs::read_to_string(server.vault.path().join(path)).unwrap();
        assert!(saved == text, "{path}");
    }
    let hash = server
        .call("contentHash", json!({ "path": "Data.json" }))
        .await;
    let reply = server
        .call(
            "setText",
            json!({ "path": "Data.json", "pages": [text], "hash": hash.json() }),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.text());
}

#[tokio::test]
async fn a_body_past_the_limit_is_refused() {
    let mut server = Server::signed_in(&[("Data.json", "{}")]).await;
    let text = "0".repeat(65 * 1024 * 1024);
    let reply = server
        .call("writeFile", json!({ "path": "Data.json", "text": text }))
        .await;
    assert_eq!(reply.status, StatusCode::PAYLOAD_TOO_LARGE);
    let kept = std::fs::read_to_string(server.vault.path().join("Data.json")).unwrap();
    assert_eq!(kept, "{}");
}
