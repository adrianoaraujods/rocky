//! The vault API: `POST /api/vault/<method>` for each method of `Client` in
//! `@rocky/client`, with its arguments by name in a JSON object.
//! `@rocky/client/http` is the other side; keep the two in step. Mirrors the
//! Tauri shell's commands (`apps/tauri/src-tauri/src/vault.rs`).
//!
//! A call answers with its result as JSON (`null` when there is none), or
//! fails with `{ code, message }`, `code` being a `ClientErrorCode`.

use std::path::PathBuf;

use axum::extract::{DefaultBodyLimit, Json, State as Extract};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Router, middleware};
use base64::Engine as _;
use rocky_core::{
    DocumentType, FolderChanges, FolderDetails, FolderStorage, Heading, MadeFile, NoteInEditor,
    NoteSummary, PluginFolder, PropertyHiding, PropertyType, PropertyTypes, PropertyUse,
    ResolvedLink, SearchResult, Settings, SheetBacklink, Snippet, TemplateInsertion,
    TemplateValues, TrashEntry, TreeChanges, UnreadLinks, Unreadable, Vault, VaultPath,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::SharedVault;
use crate::auth::require_sign_in;
use crate::properties::{self, Entry, NoteProperties};

#[derive(Clone)]
pub struct State {
    pub vault: SharedVault,
    /// The vault folder.
    pub root: PathBuf,
    /// External-change deltas from the vault watcher.
    pub changes: tokio::sync::broadcast::Sender<rocky_core::IndexDelta>,
}

/// A failed call.
#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Json(json!({ "code": self.code, "message": self.message }));
        (self.status, body).into_response()
    }
}

impl From<rocky_core::Error> for ApiError {
    fn from(error: rocky_core::Error) -> Self {
        use rocky_core::Error;
        let (status, code) = match &error {
            Error::InvalidPath(_) => (StatusCode::BAD_REQUEST, "InvalidPath"),
            Error::NotFound(_) => (StatusCode::NOT_FOUND, "NotFound"),
            Error::NotANote(_) => (StatusCode::BAD_REQUEST, "NotANote"),
            Error::InvalidWord(_) => (StatusCode::BAD_REQUEST, "InvalidWord"),
            Error::InvalidProperties(_) => (StatusCode::BAD_REQUEST, "InvalidProperties"),
            Error::Storage(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Storage"),
            Error::InvalidName { .. } => (StatusCode::BAD_REQUEST, "InvalidName"),
            Error::AlreadyExists(_) => (StatusCode::CONFLICT, "AlreadyExists"),
            Error::DuplicateName { .. } => (StatusCode::CONFLICT, "DuplicateName"),
            Error::UnknownNoteType(_) => (StatusCode::BAD_REQUEST, "UnknownNoteType"),
            Error::InvalidTemplate { .. } => (StatusCode::BAD_REQUEST, "InvalidTemplate"),
            Error::LinksNotUpdated { .. } => (StatusCode::CONFLICT, "LinksNotUpdated"),
        };
        Self::new(status, code, error.to_string())
    }
}

type Result<T> = std::result::Result<Json<T>, ApiError>;

/// Which vault to open: `VaultRef` in `@rocky/client`. This server has one,
/// its vault folder, named after the folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VaultRef {
    Server {
        name: String,
    },
    #[serde(other)]
    Other,
}

impl State {
    fn vault_ref(&self) -> VaultRef {
        let name = self.root.file_name().map_or_else(
            || "Vault".to_owned(),
            |name| name.to_string_lossy().into_owned(),
        );
        VaultRef::Server { name }
    }
}

/// Anything else under `/api`.
pub async fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "Unknown", "No such API")
}

/// The largest body a call may have. Files travel in it whole, spreadsheets
/// as base64, which adds a third; axum's own limit is 2 MB.
const MAX_BODY: usize = 64 * 1024 * 1024;

pub fn router(state: State) -> Router {
    Router::new()
        .route("/vault/openVault", post(open_vault))
        .route("/vault/events", get(crate::watch::events))
        .route("/vault/tree", post(tree))
        .route("/vault/readNote", post(read_note))
        .route("/vault/writeNote", post(write_note))
        .route("/vault/writeFile", post(write_file))
        .route("/vault/writeFileBytes", post(write_file_bytes))
        .route("/vault/createFile", post(create_file))
        .route("/vault/createNote", post(create_note))
        .route("/vault/copyFile", post(copy_file))
        .route("/vault/createFromTemplate", post(create_from_template))
        .route("/vault/insertTemplate", post(insert_template))
        .route("/vault/newNoteTemplate", post(new_note_template))
        .route("/vault/folderSettings", post(folder_settings))
        .route("/vault/changeFolderSettings", post(change_folder_settings))
        .route("/vault/createFolder", post(create_folder))
        .route("/vault/resolveLink", post(resolve_link))
        .route("/vault/linkTarget", post(link_target))
        .route("/vault/noteHeadings", post(note_headings))
        .route("/vault/listNotes", post(list_notes))
        .route("/vault/listProperties", post(list_properties))
        .route("/vault/propertyTypes", post(property_types))
        .route("/vault/setPropertyType", post(set_property_type))
        .route("/vault/setPropertyHidden", post(set_property_hidden))
        .route("/vault/readDictionary", post(read_dictionary))
        .route("/vault/addWord", post(add_word))
        .route("/vault/removeWord", post(remove_word))
        .route("/vault/search", post(search))
        .route("/vault/pendingText", post(pending_text))
        .route("/vault/contentHash", post(content_hash))
        .route("/vault/setText", post(set_text))
        .route("/vault/clearText", post(clear_text))
        .route("/vault/backlinks", post(backlinks))
        .route("/vault/sheetBacklinks", post(sheet_backlinks))
        .route("/vault/unreadLinks", post(unread_links))
        .route("/vault/unreadable", post(unreadable))
        .route("/vault/usedBy", post(used_by))
        .route("/vault/dependents", post(dependents))
        .route("/vault/readFile", post(read_file))
        .route("/vault/renameRewrites", post(rename_rewrites))
        .route("/vault/moveRewrites", post(move_rewrites))
        .route("/vault/applyLinkRewrites", post(apply_link_rewrites))
        .route("/vault/rename", post(rename))
        .route("/vault/moveTo", post(move_to))
        .route("/vault/trash", post(trash))
        .route("/vault/addClone", post(add_clone))
        .route("/vault/removeClone", post(remove_clone))
        .route("/vault/trashed", post(trashed))
        .route("/vault/restore", post(restore))
        .route("/vault/createChildNote", post(create_child_note))
        .route("/vault/drawingConversion", post(drawing_conversion))
        .route("/vault/convertDrawing", post(convert_drawing))
        .route("/vault/readSettings", post(read_settings))
        .route("/vault/hasSettings", post(has_settings))
        .route("/vault/writeSettings", post(write_settings))
        .route("/vault/listSnippets", post(list_snippets))
        .route("/vault/listPlugins", post(list_plugins))
        .route("/vault/readPluginFile", post(read_plugin_file))
        .route("/vault/readLayout", post(read_layout))
        .route("/vault/writeLayout", post(write_layout))
        .route("/vault/readProperties", post(read_properties))
        .route("/vault/writeProperties", post(write_properties))
        .route("/vault/recentVaults", post(recent_vaults))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .route_layer(middleware::from_fn(require_sign_in))
        .with_state(state)
}

#[derive(Deserialize)]
struct OpenVault {
    vault: VaultRef,
}

/// Opens the server's vault again, rebuilding its index from the folder.
async fn open_vault(Extract(state): Extract<State>, Json(args): Json<OpenVault>) -> Result<()> {
    if args.vault != state.vault_ref() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "InvalidPath",
            "This server only has its own vault",
        ));
    }
    let reopened = Vault::open(FolderStorage::new(&state.root)?.watched()).await?;
    *state.vault.lock().await = reopened;
    Ok(Json(()))
}

#[derive(Deserialize)]
struct Tree {
    /// The revision of the tree that the browser has.
    since: Option<String>,
}

async fn tree(Extract(state): Extract<State>, Json(args): Json<Tree>) -> Result<TreeChanges> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.tree_since(args.since.as_deref())))
}

#[derive(Deserialize)]
struct PathArgs {
    path: String,
}

async fn read_note(Extract(state): Extract<State>, Json(args): Json<PathArgs>) -> Result<String> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.read_note(&VaultPath::new(&args.path)?).await?))
}

#[derive(Deserialize)]
struct WriteNote {
    path: String,
    text: String,
}

async fn write_note(Extract(state): Extract<State>, Json(args): Json<WriteNote>) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault
        .write_note(&VaultPath::new(&args.path)?, &args.text)
        .await?;
    Ok(Json(()))
}

/// Saves `text` as the existing file at `path` (issue #92): code and other
/// text files, which `writeNote` refuses. Never creates the file.
async fn write_file(Extract(state): Extract<State>, Json(args): Json<WriteNote>) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault
        .write_text(&VaultPath::new(&args.path)?, &args.text)
        .await?;
    Ok(Json(()))
}

#[derive(Deserialize)]
struct WriteBytes {
    path: String,
    /// The file's bytes, base64 (standard alphabet) in the JSON body.
    bytes: String,
}

/// Saves the bytes as the existing file at `path`: a plugin's binary file,
/// such as a spreadsheet's `.xlsx`. Never creates the file.
async fn write_file_bytes(
    Extract(state): Extract<State>,
    Json(args): Json<WriteBytes>,
) -> Result<()> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&args.bytes)
        .map_err(|error| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "Unknown",
                format!("The bytes are not base64: {error}"),
            )
        })?;
    let mut vault = state.vault.lock().await;
    vault
        .write_file(&VaultPath::new(&args.path)?, &bytes)
        .await?;
    Ok(Json(()))
}

#[derive(Deserialize)]
struct Create {
    folder: String,
    name: String,
}

#[derive(Deserialize)]
struct CreateFile {
    folder: String,
    name: String,
    text: String,
}

/// Creates the file `name` (with its extension) in `folder` holding `text`,
/// for a plugin's own kind of file; resolves to its path.
async fn create_file(
    Extract(state): Extract<State>,
    Json(args): Json<CreateFile>,
) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let path = vault
        .create_file(
            &VaultPath::new(&args.folder)?,
            &args.name,
            args.text.as_bytes(),
        )
        .await?;
    Ok(Json(path.as_str().to_owned()))
}

/// Copies the note or file at `path` next to it, under the first free numbered
/// name.
async fn copy_file(Extract(state): Extract<State>, Json(args): Json<PathArgs>) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let path = vault.copy_file(&VaultPath::new(&args.path)?).await?;
    Ok(Json(path.as_str().to_owned()))
}

#[derive(Deserialize)]
struct CreateFromTemplate {
    template: String,
    folder: String,
    name: String,
    /// The user's local time, `2026-12-24T14:30:05`: the server can be in
    /// another place.
    now: String,
}

/// Creates a file from a template, its `{{ name }}` marks filled in.
async fn create_from_template(
    Extract(state): Extract<State>,
    Json(args): Json<CreateFromTemplate>,
) -> Result<MadeFile> {
    let template = VaultPath::new(&args.template)?;
    let folder = VaultPath::new(&args.folder)?;
    let values = TemplateValues::at(&args.now)?;
    let mut vault = state.vault.lock().await;
    let made = vault.create_from_template(&template, &folder, &args.name, &values);
    Ok(Json(made.await?))
}

#[derive(Deserialize)]
struct InsertTemplate {
    template: String,
    note: NoteInEditor,
    /// As in [`CreateFromTemplate`].
    now: String,
}

/// What puts a template in a note that is being edited. It changes nothing.
async fn insert_template(
    Extract(state): Extract<State>,
    Json(args): Json<InsertTemplate>,
) -> Result<TemplateInsertion> {
    let template = VaultPath::new(&args.template)?;
    let values = TemplateValues::at(&args.now)?;
    let vault = state.vault.lock().await;
    let insertion = vault
        .insert_template(&template, &args.note, &values)
        .await?;
    Ok(Json(insertion))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewNoteTemplate {
    place: String,
    document_type: Option<String>,
}

/// The template that a new note starts from, by the folders' settings
/// (ADR-0043).
async fn new_note_template(
    Extract(state): Extract<State>,
    Json(args): Json<NewNoteTemplate>,
) -> Result<Option<String>> {
    let place = VaultPath::new(&args.place)?;
    let of = args.document_type.map(DocumentType::new);
    let vault = state.vault.lock().await;
    let template = vault.new_note_template(&place, of.as_ref()).await?;
    Ok(Json(template.map(|path| path.as_str().to_owned())))
}

#[derive(Deserialize)]
struct FolderArgs {
    folder: String,
}

async fn folder_settings(
    Extract(state): Extract<State>,
    Json(args): Json<FolderArgs>,
) -> Result<FolderDetails> {
    let folder = VaultPath::new(&args.folder)?;
    let vault = state.vault.lock().await;
    Ok(Json(vault.folder_settings(&folder).await?))
}

#[derive(Deserialize)]
struct ChangeFolderSettings {
    folder: String,
    changes: FolderChanges,
}

async fn change_folder_settings(
    Extract(state): Extract<State>,
    Json(args): Json<ChangeFolderSettings>,
) -> Result<()> {
    let folder = VaultPath::new(&args.folder)?;
    let mut vault = state.vault.lock().await;
    vault.change_folder_settings(&folder, &args.changes).await?;
    Ok(Json(()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNote {
    folder: String,
    name: String,
    /// The id of the note type to create; the vault's default when absent.
    document_type: Option<String>,
}

async fn create_note(
    Extract(state): Extract<State>,
    Json(args): Json<CreateNote>,
) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let folder = VaultPath::new(&args.folder)?;
    let path = match args.document_type {
        Some(id) => {
            vault
                .create_note_of(&folder, &args.name, &rocky_core::DocumentType::new(id))
                .await?
        }
        None => vault.create_note(&folder, &args.name).await?,
    };
    Ok(Json(path.as_str().to_owned()))
}

async fn create_folder(Extract(state): Extract<State>, Json(args): Json<Create>) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let path = vault
        .create_folder(&VaultPath::new(&args.folder)?, &args.name)
        .await?;
    Ok(Json(path.as_str().to_owned()))
}

#[derive(Deserialize)]
struct ResolveLink {
    from: String,
    target: String,
}

/// What a link written in the note `from` with destination `target` points
/// at (ADR-0021, ADR-0030).
async fn resolve_link(
    Extract(state): Extract<State>,
    Json(args): Json<ResolveLink>,
) -> Result<ResolvedLink> {
    let vault = state.vault.lock().await;
    Ok(Json(
        vault.resolve_link(&VaultPath::new(&args.from)?, &args.target),
    ))
}

#[derive(Deserialize)]
struct LinkTarget {
    from: String,
    path: String,
}

/// The target a new link to `path`, written in the note at `from`, should
/// carry, in the workspace setting's style (ADR-0021).
async fn link_target(
    Extract(state): Extract<State>,
    Json(args): Json<LinkTarget>,
) -> Result<String> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.link_target(
        &VaultPath::new(&args.from)?,
        &VaultPath::new(&args.path)?,
    )))
}

#[derive(Deserialize)]
struct NoteHeadings {
    path: String,
}

/// The headings in the note at `path`: each `=` heading, with its text and,
/// when it has one, its Typst label (issue #63).
async fn note_headings(
    Extract(state): Extract<State>,
    Json(args): Json<NoteHeadings>,
) -> Result<Vec<Heading>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.note_headings(&VaultPath::new(&args.path)?)))
}

/// Searches every note's content for `query`, case-insensitively (issue
/// #71). Matching notes carry each matching line as context.
#[derive(Deserialize)]
struct Search {
    query: String,
}

async fn search(
    Extract(state): Extract<State>,
    Json(args): Json<Search>,
) -> Result<Vec<SearchResult>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.search(&args.query).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentTypeArgs {
    document_type: String,
}

/// The files of `documentType` whose text a plugin has yet to extract for
/// search, or whose file changed since (issue #94).
async fn pending_text(
    Extract(state): Extract<State>,
    Json(args): Json<DocumentTypeArgs>,
) -> Result<Vec<VaultPath>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.pending_text(&args.document_type)))
}

/// What tells the content the file at `path` has now from any other, for
/// `setText`.
async fn content_hash(
    Extract(state): Extract<State>,
    Json(args): Json<PathArgs>,
) -> Result<Option<String>> {
    let vault = state.vault.lock().await;
    Ok(Json(
        vault.content_hash(&VaultPath::new(&args.path)?).await?,
    ))
}

#[derive(Deserialize)]
struct SetText {
    path: String,
    pages: Vec<String>,
    hash: String,
}

/// Keeps `pages` as the searchable text of the file at `path` (issue #94),
/// extracted from the content with `hash`.
async fn set_text(Extract(state): Extract<State>, Json(args): Json<SetText>) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault
        .set_text(&VaultPath::new(&args.path)?, args.pages, &args.hash)
        .await?;
    Ok(Json(()))
}

/// Drops everything extracted for `documentType` (issue #94).
async fn clear_text(
    Extract(state): Extract<State>,
    Json(args): Json<DocumentTypeArgs>,
) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault.clear_text(&args.document_type).await?;
    Ok(Json(()))
}

/// Every note with its title and aliases, sorted by path, from the index.
async fn list_notes(Extract(state): Extract<State>) -> Result<Vec<NoteSummary>> {
    Ok(Json(state.vault.lock().await.list_notes()))
}

/// Each property key with its values and how many notes use them.
async fn list_properties(Extract(state): Extract<State>) -> Result<Vec<PropertyUse>> {
    Ok(Json(state.vault.lock().await.list_properties()))
}

/// The type of each property key in the vault (issue #155), and when it is hidden.
async fn property_types(Extract(state): Extract<State>) -> Result<Vec<PropertyTypes>> {
    Ok(Json(state.vault.lock().await.property_types().await?))
}

#[derive(Deserialize)]
struct SetPropertyType {
    key: String,
    r#type: Option<PropertyType>,
}

/// Chooses the type of a property for every note.
async fn set_property_type(
    Extract(state): Extract<State>,
    Json(args): Json<SetPropertyType>,
) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault.set_property_type(&args.key, args.r#type).await?;
    Ok(Json(()))
}

#[derive(Deserialize)]
struct SetPropertyHidden {
    key: String,
    hidden: Option<PropertyHiding>,
}

/// Hides a property in every note, or shows it (issue #156).
async fn set_property_hidden(
    Extract(state): Extract<State>,
    Json(args): Json<SetPropertyHidden>,
) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault.set_property_hidden(&args.key, args.hidden).await?;
    Ok(Json(()))
}

/// The words the user added to the vault's spelling (issue #163).
async fn read_dictionary(Extract(state): Extract<State>) -> Result<Vec<String>> {
    Ok(Json(state.vault.lock().await.read_dictionary().await?))
}

#[derive(Deserialize)]
struct Word {
    word: String,
}

/// Adds a word to them.
async fn add_word(Extract(state): Extract<State>, Json(args): Json<Word>) -> Result<()> {
    state.vault.lock().await.add_word(&args.word).await?;
    Ok(Json(()))
}

/// Takes a word out of them.
async fn remove_word(Extract(state): Extract<State>, Json(args): Json<Word>) -> Result<()> {
    state.vault.lock().await.remove_word(&args.word).await?;
    Ok(Json(()))
}

/// The notes that link to the note at `path`, sorted by path (issue #65).
#[derive(Deserialize)]
struct Backlinks {
    path: String,
}

async fn backlinks(
    Extract(state): Extract<State>,
    Json(args): Json<Backlinks>,
) -> Result<Vec<VaultPath>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.backlinks(&VaultPath::new(&args.path)?).await?))
}

/// The cells of spreadsheets that link to the note or file at `path`.
async fn sheet_backlinks(
    Extract(state): Extract<State>,
    Json(args): Json<PathArgs>,
) -> Result<Vec<SheetBacklink>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.sheet_backlinks(&VaultPath::new(&args.path)?)))
}

/// The spreadsheets and notes whose links could not be read, and why.
async fn unread_links(Extract(state): Extract<State>) -> Result<Vec<UnreadLinks>> {
    Ok(Json(state.vault.lock().await.unread_links()))
}

/// The folders and files that could not be read, and why.
async fn unreadable(Extract(state): Extract<State>) -> Result<Vec<Unreadable>> {
    Ok(Json(state.vault.lock().await.unreadable()))
}

/// The notes that import, include or embed `path` directly (ADR-0024,
/// issue #68), sorted by path. Empty when none do.
async fn used_by(
    Extract(state): Extract<State>,
    Json(args): Json<PathArgs>,
) -> Result<Vec<VaultPath>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.used_by(&VaultPath::new(&args.path)?)))
}

/// Every note that depends on `path` directly or transitively (issue #68,
/// for re-rendering after an edit). Sorted, without duplicates, never
/// `path` itself.
async fn dependents(
    Extract(state): Extract<State>,
    Json(args): Json<PathArgs>,
) -> Result<Vec<VaultPath>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.dependents(&VaultPath::new(&args.path)?)))
}

/// The bytes of the file at `path` (issue #68): raw `application/octet-stream`
/// bytes rather than JSON — `@rocky/client`'s HTTP transport reads them as an
/// `ArrayBuffer` — and a 404 `NotFound` when the path is not in the index or
/// storage no longer holds it, which that transport resolves to `null`.
/// `.rocky/` and ignored files are never read.
async fn read_file(Extract(state): Extract<State>, Json(args): Json<PathArgs>) -> Response {
    let path = match VaultPath::new(&args.path) {
        Ok(path) => path,
        Err(error) => return ApiError::from(error).into_response(),
    };
    let vault = state.vault.lock().await;
    match vault.read_file(&path).await {
        Ok(Some(bytes)) => {
            ([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response()
        }
        Ok(None) => ApiError::new(
            StatusCode::NOT_FOUND,
            "NotFound",
            format!("\"{}\" is not in the vault", args.path),
        )
        .into_response(),
        Err(error) => ApiError::from(error).into_response(),
    }
}

/// A [`rocky_core::LinkRewrite`] over the wire (issue #67): camelCase, with
/// the byte range as `from`/`to`, the shape `@rocky/client`'s HTTP transport
/// sends and reads.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RewriteDto {
    note: String,
    from: usize,
    to: usize,
    old_target: String,
    new_target: String,
}

impl From<&rocky_core::LinkRewrite> for RewriteDto {
    fn from(rewrite: &rocky_core::LinkRewrite) -> Self {
        Self {
            note: rewrite.note.as_str().to_owned(),
            from: rewrite.range.start,
            to: rewrite.range.end,
            old_target: rewrite.old_target.clone(),
            new_target: rewrite.new_target.clone(),
        }
    }
}

impl TryFrom<RewriteDto> for rocky_core::LinkRewrite {
    type Error = rocky_core::Error;

    fn try_from(dto: RewriteDto) -> std::result::Result<Self, Self::Error> {
        Ok(Self {
            note: VaultPath::new(&dto.note)?,
            range: dto.from..dto.to,
            old_target: dto.old_target,
            new_target: dto.new_target,
        })
    }
}

/// A [`rocky_core::ChildNote`] over the wire.
#[derive(Serialize)]
struct ChildNoteDto {
    path: String,
    parent: String,
    rewrites: Vec<RewriteDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor: Option<usize>,
}

impl From<rocky_core::ChildNote> for ChildNoteDto {
    fn from(child: rocky_core::ChildNote) -> Self {
        Self {
            path: child.path.to_string(),
            parent: child.parent.to_string(),
            rewrites: child.rewrites.iter().map(RewriteDto::from).collect(),
            cursor: child.cursor,
        }
    }
}

/// A [`rocky_core::DrawingConversion`] over the wire.
#[derive(Serialize)]
struct DrawingConversionDto {
    path: String,
    rewrites: Vec<RewriteDto>,
    parts: Vec<rocky_core::PartLink>,
}

impl From<rocky_core::DrawingConversion> for DrawingConversionDto {
    fn from(conversion: rocky_core::DrawingConversion) -> Self {
        Self {
            path: conversion.path.to_string(),
            rewrites: conversion.rewrites.iter().map(RewriteDto::from).collect(),
            parts: conversion.parts,
        }
    }
}

/// The link rewrites renaming the note at `path` to `name` would make
/// (issue #67): planned, not applied — see `apply_link_rewrites`.
#[derive(Deserialize)]
struct RenameRewrites {
    path: String,
    name: String,
}

async fn rename_rewrites(
    Extract(state): Extract<State>,
    Json(args): Json<RenameRewrites>,
) -> Result<Vec<RewriteDto>> {
    let vault = state.vault.lock().await;
    let rewrites = vault
        .rename_rewrites(&VaultPath::new(&args.path)?, &args.name)
        .await?;
    Ok(Json(rewrites.iter().map(RewriteDto::from).collect()))
}

/// The link rewrites moving the note, file or folder at `path` into
/// `folder` would make (issue #67): planned, not applied — see
/// `apply_link_rewrites`.
#[derive(Deserialize)]
struct MoveRewrites {
    path: String,
    folder: String,
}

async fn move_rewrites(
    Extract(state): Extract<State>,
    Json(args): Json<MoveRewrites>,
) -> Result<Vec<RewriteDto>> {
    let vault = state.vault.lock().await;
    let rewrites = vault
        .move_rewrites(&VaultPath::new(&args.path)?, &VaultPath::new(&args.folder)?)
        .await?;
    Ok(Json(rewrites.iter().map(RewriteDto::from).collect()))
}

/// Applies `rewrites` (from `rename_rewrites` or `move_rewrites`, issue
/// #67): each note's links are rewritten in place; stale ones are skipped.
#[derive(Deserialize)]
struct ApplyLinkRewrites {
    rewrites: Vec<RewriteDto>,
}

async fn apply_link_rewrites(
    Extract(state): Extract<State>,
    Json(args): Json<ApplyLinkRewrites>,
) -> Result<()> {
    let mut vault = state.vault.lock().await;
    let rewrites: Vec<rocky_core::LinkRewrite> = args
        .rewrites
        .into_iter()
        .map(rocky_core::LinkRewrite::try_from)
        .collect::<std::result::Result<_, _>>()?;
    vault.apply_link_rewrites(&rewrites).await?;
    Ok(Json(()))
}

#[derive(Deserialize)]
struct Rename {
    path: String,
    name: String,
}

async fn rename(Extract(state): Extract<State>, Json(args): Json<Rename>) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let path = vault
        .rename(&VaultPath::new(&args.path)?, &args.name)
        .await?;
    Ok(Json(path.as_str().to_owned()))
}

#[derive(Deserialize)]
struct MoveTo {
    path: String,
    folder: String,
}

async fn move_to(Extract(state): Extract<State>, Json(args): Json<MoveTo>) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let moved = vault
        .move_to(&VaultPath::new(&args.path)?, &VaultPath::new(&args.folder)?)
        .await?;
    Ok(Json(moved.as_str().to_owned()))
}

/// Sends the note, file or folder at `path` to the vault's trash.
async fn trash(Extract(state): Extract<State>, Json(args): Json<PathArgs>) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault.trash(&VaultPath::new(&args.path)?).await?;
    Ok(Json(()))
}

#[derive(Deserialize)]
struct AddClone {
    path: String,
    place: String,
}

/// Shows a file or folder in another folder or note too (ADR-0043).
async fn add_clone(
    Extract(state): Extract<State>,
    Json(args): Json<AddClone>,
) -> Result<ChildNoteDto> {
    let mut vault = state.vault.lock().await;
    let child = vault
        .add_clone(&VaultPath::new(&args.path)?, &VaultPath::new(&args.place)?)
        .await?;
    Ok(Json(child.into()))
}

/// Removes a clone position: its entry in the folder's settings.
#[derive(Deserialize)]
struct RemoveClone {
    path: String,
    parent: String,
}

async fn remove_clone(Extract(state): Extract<State>, Json(args): Json<RemoveClone>) -> Result<()> {
    let mut vault = state.vault.lock().await;
    vault
        .remove_clone(&VaultPath::new(&args.path)?, &VaultPath::new(&args.parent)?)
        .await?;
    Ok(Json(()))
}

/// `Trash` in `@rocky/client`.
#[derive(Serialize)]
struct Trash {
    system: bool,
    entries: Vec<TrashEntry>,
}

/// The server has no operating system trash: deletes go to the vault's
/// fallback trash.
async fn trashed(Extract(state): Extract<State>) -> Result<Trash> {
    let vault = state.vault.lock().await;
    Ok(Json(Trash {
        system: vault.uses_system_trash(),
        entries: vault.trashed().await?,
    }))
}

/// Moves the fallback-trash entry at `path` back; resolves to where it went.
async fn restore(Extract(state): Extract<State>, Json(args): Json<PathArgs>) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let path = vault.restore(&VaultPath::new(&args.path)?).await?;
    Ok(Json(path.as_str().to_owned()))
}

#[derive(Deserialize)]
struct CreateChildNote {
    parent: String,
    name: String,
    /// What it is made from, as [`CreateFromTemplate`] with `now`.
    template: Option<String>,
    now: Option<String>,
}

async fn create_child_note(
    Extract(state): Extract<State>,
    Json(args): Json<CreateChildNote>,
) -> Result<ChildNoteDto> {
    let parent = VaultPath::new(&args.parent)?;
    let template = match &args.template {
        Some(template) => Some((
            VaultPath::new(template)?,
            TemplateValues::at(args.now.as_deref().unwrap_or_default())?,
        )),
        None => None,
    };
    let template = template.as_ref().map(|(path, values)| (path, values));
    let mut vault = state.vault.lock().await;
    let child = vault
        .create_child_note_from(&parent, &args.name, template)
        .await?;
    Ok(Json(child.into()))
}

#[derive(Deserialize)]
struct PlanConversion {
    path: String,
    drawing: String,
}

/// What converting an Obsidian drawing would do (ADR-0038).
async fn drawing_conversion(
    Extract(state): Extract<State>,
    Json(args): Json<PlanConversion>,
) -> Result<DrawingConversionDto> {
    let vault = state.vault.lock().await;
    let conversion = vault
        .drawing_conversion(&VaultPath::new(&args.path)?, &args.drawing)
        .await?;
    Ok(Json(conversion.into()))
}

#[derive(Deserialize)]
struct ConvertDrawing {
    path: String,
    hash: String,
    drawing: String,
}

async fn convert_drawing(
    Extract(state): Extract<State>,
    Json(args): Json<ConvertDrawing>,
) -> Result<String> {
    let mut vault = state.vault.lock().await;
    let made = vault
        .convert_drawing(&VaultPath::new(&args.path)?, &args.hash, &args.drawing)
        .await?;
    Ok(Json(made.as_str().to_owned()))
}

async fn read_settings(Extract(state): Extract<State>) -> Result<Settings> {
    Ok(Json(state.vault.lock().await.settings().clone()))
}

/// Whether the vault has saved settings; without them it is being opened for
/// the first time (issue #106).
async fn has_settings(Extract(state): Extract<State>) -> Result<bool> {
    Ok(Json(state.vault.lock().await.has_settings()))
}

#[derive(Deserialize)]
struct WriteSettings {
    settings: Settings,
}

async fn write_settings(
    Extract(state): Extract<State>,
    Json(args): Json<WriteSettings>,
) -> Result<()> {
    state
        .vault
        .lock()
        .await
        .write_settings(args.settings)
        .await?;
    Ok(Json(()))
}

/// The CSS files in `.rocky/snippets/`, sorted by name (issue #72).
async fn list_snippets(Extract(state): Extract<State>) -> Result<Vec<Snippet>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.list_snippets().await?))
}

/// The folders in `.rocky/plugins/` (issue #91); empty until the vault allows
/// third-party plugins.
async fn list_plugins(Extract(state): Extract<State>) -> Result<Vec<PluginFolder>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.list_plugins().await?))
}

#[derive(Deserialize)]
struct ReadPluginFile {
    id: String,
    path: String,
}

/// The text of a file in a third-party plugin's folder (issue #91), or null.
async fn read_plugin_file(
    Extract(state): Extract<State>,
    Json(args): Json<ReadPluginFile>,
) -> Result<Option<String>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.read_plugin_file(&args.id, &args.path).await?))
}

/// The window layout kept in `.rocky/layout.json` (issue #87), or null.
async fn read_layout(Extract(state): Extract<State>) -> Result<Option<String>> {
    let vault = state.vault.lock().await;
    Ok(Json(vault.read_layout().await?))
}

#[derive(Deserialize)]
struct WriteLayout {
    layout: String,
}

async fn write_layout(Extract(state): Extract<State>, Json(args): Json<WriteLayout>) -> Result<()> {
    let vault = state.vault.lock().await;
    vault.write_layout(&args.layout).await?;
    Ok(Json(()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadProperties {
    text: String,
    /// The note's, which says where its properties are.
    #[serde(default = "DocumentType::typst")]
    document_type: DocumentType,
}

async fn read_properties(Json(args): Json<ReadProperties>) -> Json<NoteProperties> {
    Json(properties::read(&args.text, &args.document_type))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteProperties {
    text: String,
    properties: Vec<Entry>,
    #[serde(default = "DocumentType::typst")]
    document_type: DocumentType,
}

async fn write_properties(Json(args): Json<WriteProperties>) -> Result<String> {
    Ok(Json(properties::write(
        &args.text,
        args.properties,
        &args.document_type,
    )?))
}

/// The server's one vault.
async fn recent_vaults(Extract(state): Extract<State>) -> Json<Vec<VaultRef>> {
    Json(vec![state.vault_ref()])
}
