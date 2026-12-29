//! The vault core, running natively (ADR-0016): `rocky-core` on a folder on
//! the device, served to the webview as commands. `@rocky/client/tauri` is
//! the other side of these commands; keep the two in step.
//!
//! The open vault sits behind an async mutex, so calls run one at a time, in
//! the order they arrive, as the Worker transport runs them on the web.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use rocky_core::{
    FolderStorage, Heading, NodeKind, NoteSummary, ParentResolution, PluginFolder, ResolvedLink,
    SearchResult, Settings, SheetBacklink, Snippet, SweepStep, TrashEntry, TreeChanges,
    UnreadSpreadsheet, Unreadable, Vault, VaultPath, sweep_pause,
};
use serde::{Deserialize, Serialize};
use tauri::Emitter as _;
use tauri::async_runtime::Mutex;
use tauri_plugin_opener::OpenerExt as _;

use crate::recent::RecentVaults;

/// The vault the webview has open, if any. Cloneable, so the watcher's
/// sweep task (issue #60) can hold the same state; the second field counts
/// opens, and a sweep for an earlier generation stops itself. The third
/// field is the vault's folder, which a terminal starts in (issue #99). The
/// fourth counts the openings and the removals from the recent vaults asked
/// for: a folder that is slow to answer opens nothing, and is not listed again,
/// once another was asked for.
#[derive(Clone, Default)]
pub struct OpenVault(
    Arc<Mutex<Option<Vault<FolderStorage>>>>,
    Arc<AtomicU64>,
    Arc<std::sync::Mutex<Option<PathBuf>>>,
    Arc<AtomicU64>,
);

impl OpenVault {
    /// The open vault's folder on the device, if a vault is open.
    pub fn root(&self) -> Option<PathBuf> {
        self.2.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// Spawns the watcher's sweep for this open (issue #60): every so often
/// ([`Vault::pause_after`]) it reconciles the index with the folder
/// (`Vault::sweep_step`) and emits
/// `vault-changed` with what changed outside Rocky, as index deltas —
/// paths, never file bytes. Every open bumps the generation, so a sweep
/// for a vault that was replaced or closed stops itself, and tasks never
/// pile up.
fn spawn_watcher(app: tauri::AppHandle, open: OpenVault) {
    let generation = open.1.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        let mut pause = sweep_pause(Duration::ZERO);
        loop {
            tokio::time::sleep(pause).await;
            if open.1.load(Ordering::SeqCst) != generation {
                break;
            }
            // Calls that wait for the vault get it between two steps.
            let mut busy = Duration::ZERO;
            let swept = loop {
                let mut vault = open.0.lock().await;
                // Replaced or closed since the last step.
                if open.1.load(Ordering::SeqCst) != generation {
                    return;
                }
                let Some(vault) = vault.as_mut() else {
                    break Ok(None);
                };
                let started = Instant::now();
                let step = vault.sweep_step().await;
                busy += started.elapsed();
                let found = matches!(step, Ok(SweepStep::Done(Some(_))));
                pause = vault.pause_after(busy, found);
                match step {
                    Ok(SweepStep::More) => {}
                    Ok(SweepStep::Done(delta)) => break Ok(delta),
                    Err(error) => break Err(error),
                }
            };
            // Busy or a storage hiccup: the next sweep reconciles.
            if let Ok(Some(delta)) = swept {
                // A window that is gone takes this sweep with it.
                if app.emit("vault-changed", &delta).is_err() {
                    break;
                }
            }
        }
    });
}

/// Which vault to open: `VaultRef` in `@rocky/client`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VaultRef {
    /// A folder on the device, by its absolute path.
    Folder { path: PathBuf },
    /// A vault in a browser's storage, which this shell has none of.
    Browser { name: String },
}

/// A failed call, as `@rocky/client` reports it: `ClientErrorCode` and a
/// message.
#[derive(Debug, Serialize)]
pub struct CommandError {
    code: &'static str,
    message: String,
}

impl CommandError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl From<rocky_core::Error> for CommandError {
    fn from(error: rocky_core::Error) -> Self {
        use rocky_core::Error;
        let code = match &error {
            Error::InvalidPath(_) => "InvalidPath",
            Error::NotFound(_) => "NotFound",
            Error::NotANote(_) => "NotANote",
            Error::InvalidProperties(_) => "InvalidProperties",
            Error::Storage(_) => "Storage",
            Error::InvalidName { .. } => "InvalidName",
            Error::AlreadyExists(_) => "AlreadyExists",
            Error::DuplicateName { .. } => "DuplicateName",
            Error::UnknownNoteType(_) => "UnknownNoteType",
            Error::LinksNotUpdated { .. } => "LinksNotUpdated",
        };
        Self::new(code, error.to_string())
    }
}

type Result<T> = std::result::Result<T, CommandError>;

/// Opens the vault in `vault`'s folder, replacing the open one, and puts it
/// at the top of the recent vaults, as the last vault too. Gives why that
/// could not be saved, if it could not: the vault is open all the same.
#[tauri::command]
pub async fn open_vault(
    app: tauri::AppHandle,
    open: tauri::State<'_, OpenVault>,
    recent: tauri::State<'_, RecentVaults>,
    vault: VaultRef,
) -> Result<Option<String>> {
    let VaultRef::Folder { path } = vault else {
        return Err(CommandError::new(
            "InvalidPath",
            "Browser vaults are not available in the desktop app",
        ));
    };
    let asked = open.3.fetch_add(1, Ordering::SeqCst) + 1;
    // One spelling per folder, so the recent list never repeats it.
    let path = std::fs::canonicalize(&path).map_err(|error| {
        CommandError::new("Storage", format!("\"{}\": {error}", path.display()))
    })?;
    let opened = Vault::open(storage(&path)?).await?;
    {
        let mut vault = open.0.lock().await;
        if open.3.load(Ordering::SeqCst) != asked {
            return Err(CommandError::new(
                "Storage",
                format!("\"{}\" was left before it opened", path.display()),
            ));
        }
        *open.2.lock().unwrap_or_else(|e| e.into_inner()) = Some(path.clone());
        *vault = Some(opened);
    }
    spawn_watcher(app, open.inner().clone());
    Ok(recent.record(path).err().map(|error| error.to_string()))
}

/// The open vault's folder tree: what changed in it since the revision
/// `since`, or all of it.
#[tauri::command]
pub async fn vault_tree(
    open: tauri::State<'_, OpenVault>,
    since: Option<String>,
) -> Result<TreeChanges> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault.tree_since(since.as_deref()))
}

/// The text of the note at `path`.
#[tauri::command]
pub async fn read_note(open: tauri::State<'_, OpenVault>, path: String) -> Result<String> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.read_note(&VaultPath::new(&path)?).await?)
}

/// Saves `text` as the note at `path`, creating it when needed.
#[tauri::command]
pub async fn write_note(
    open: tauri::State<'_, OpenVault>,
    path: String,
    text: String,
) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault.write_note(&VaultPath::new(&path)?, &text).await?)
}

/// Saves `text` as the existing file at `path` (issue #92): code and other
/// text files. Never creates the file.
#[tauri::command]
pub async fn write_file(
    open: tauri::State<'_, OpenVault>,
    path: String,
    text: String,
) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault.write_text(&VaultPath::new(&path)?, &text).await?)
}

/// Saves `bytes` (base64: Tauri's raw request bodies do not reach Android) as
/// the existing file at `path`: a plugin's binary file, such as a
/// spreadsheet's `.xlsx`. Never creates the file.
#[tauri::command]
pub async fn write_file_bytes(
    open: tauri::State<'_, OpenVault>,
    path: String,
    bytes: String,
) -> Result<()> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(bytes)
        .map_err(|error| {
            CommandError::new("Unknown", format!("The bytes are not base64: {error}"))
        })?;
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault.write_file(&VaultPath::new(&path)?, &bytes).await?)
}

/// Creates the file `name` (with its extension) in `folder` holding `text`,
/// for a plugin's own kind of file; resolves to its path.
#[tauri::command]
pub async fn create_file(
    open: tauri::State<'_, OpenVault>,
    folder: String,
    name: String,
    text: String,
) -> Result<String> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let path = vault
        .create_file(&VaultPath::new(&folder)?, &name, text.as_bytes())
        .await?;
    Ok(path.as_str().to_owned())
}

/// Creates an empty note named `name` (without its extension) in `folder`,
/// of the note type `document_type` or the vault's default; resolves to its
/// path.
#[tauri::command]
pub async fn create_note(
    open: tauri::State<'_, OpenVault>,
    folder: String,
    name: String,
    document_type: Option<String>,
) -> Result<String> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let folder = VaultPath::new(&folder)?;
    let path = match document_type {
        Some(id) => {
            vault
                .create_note_of(&folder, &name, &rocky_core::DocumentType::new(id))
                .await?
        }
        None => vault.create_note(&folder, &name).await?,
    };
    Ok(path.as_str().to_owned())
}

/// Creates an empty folder named `name` in `folder`; resolves to its path.
#[tauri::command]
pub async fn create_folder(
    open: tauri::State<'_, OpenVault>,
    folder: String,
    name: String,
) -> Result<String> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let path = vault
        .create_folder(&VaultPath::new(&folder)?, &name)
        .await?;
    Ok(path.as_str().to_owned())
}

/// Renames a note, folder or Internet Shortcut, returning its new path.
/// Notes and shortcuts take a name without their extension.
#[tauri::command]
pub async fn rename(
    open: tauri::State<'_, OpenVault>,
    path: String,
    name: String,
) -> Result<String> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let renamed = vault.rename(&VaultPath::new(&path)?, &name).await?;
    Ok(renamed.as_str().to_owned())
}

/// Moves the note, file or folder at `path` into `folder`; resolves to its
/// new path.
#[tauri::command]
pub async fn move_to(
    open: tauri::State<'_, OpenVault>,
    path: String,
    folder: String,
) -> Result<String> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let moved = vault
        .move_to(&VaultPath::new(&path)?, &VaultPath::new(&folder)?)
        .await?;
    Ok(moved.as_str().to_owned())
}

/// A device folder's storage. Desktop deletes go to the operating system's
/// trash; Android has none, so they go to the vault's fallback trash.
fn storage(path: &std::path::Path) -> Result<FolderStorage> {
    let storage = FolderStorage::new(path)?.watched();
    #[cfg(desktop)]
    let storage = storage.with_system_trash();
    Ok(storage)
}

/// Moves the note, file or folder at `path` to the trash.
#[tauri::command]
pub async fn trash(open: tauri::State<'_, OpenVault>, path: String) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault.trash(&VaultPath::new(&path)?).await?)
}

/// Removes a clone position by editing only the note's `parents` property.
#[tauri::command]
pub async fn remove_clone(
    open: tauri::State<'_, OpenVault>,
    path: String,
    parent: String,
) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault
        .remove_clone(&VaultPath::new(&path)?, &VaultPath::new(&parent)?)
        .await?)
}

/// `Trash` in `@rocky/client`.
#[derive(Debug, Serialize)]
pub struct Trash {
    system: bool,
    entries: Vec<TrashEntry>,
}

/// The open vault's trash: whether deletes go to the system trash, and
/// what the fallback trash holds.
#[tauri::command]
pub async fn trashed(open: tauri::State<'_, OpenVault>) -> Result<Trash> {
    let vault = open.0.lock().await;
    let vault = opened(&vault)?;
    Ok(Trash {
        system: vault.uses_system_trash(),
        entries: vault.trashed().await?,
    })
}

/// Moves the fallback-trash entry at `path` back to its original path;
/// resolves to that path.
#[tauri::command]
pub async fn restore(open: tauri::State<'_, OpenVault>, path: String) -> Result<String> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let restored = vault.restore(&VaultPath::new(&path)?).await?;
    Ok(restored.as_str().to_owned())
}

/// What the link `target`, written in the note at
/// `from`, points at (ADR-0021, ADR-0030).
#[tauri::command]
pub async fn resolve_link(
    open: tauri::State<'_, OpenVault>,
    from: String,
    target: String,
) -> Result<ResolvedLink> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.resolve_link(&VaultPath::new(&from)?, &target))
}

/// What `target`, an entry of `parents` in the note at `from`, leads to
/// (ADR-0025).
#[tauri::command]
pub async fn resolve_parent(
    open: tauri::State<'_, OpenVault>,
    from: String,
    target: String,
) -> Result<ParentResolution> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.resolve_parent_link(&VaultPath::new(&from)?, &target))
}

/// The target a new link to `path`, written in the note at `from`, should
/// carry, in the workspace setting's style (ADR-0021).
#[tauri::command]
pub async fn link_target(
    open: tauri::State<'_, OpenVault>,
    from: String,
    path: String,
) -> Result<String> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.link_target(&VaultPath::new(&from)?, &VaultPath::new(&path)?))
}

/// The headings in the note at `path`: each `=` heading, with its text and,
/// when it has one, its Typst label (issue #63).
#[tauri::command]
pub async fn note_headings(
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<Vec<Heading>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.note_headings(&VaultPath::new(&path)?))
}

/// Searches every note's content for `query`, case-insensitively (issue
/// #71). Matching notes carry each matching line as context.
#[tauri::command]
pub async fn search(open: tauri::State<'_, OpenVault>, query: String) -> Result<Vec<SearchResult>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.search(&query).await?)
}

/// The files of `document_type` whose text a plugin has yet to extract for
/// search, or whose file changed since (issue #94).
#[tauri::command]
pub async fn pending_text(
    open: tauri::State<'_, OpenVault>,
    document_type: String,
) -> Result<Vec<VaultPath>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.pending_text(&document_type))
}

/// What tells the content the file at `path` has now from any other, for
/// `set_text`.
#[tauri::command]
pub async fn content_hash(
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<Option<String>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?
        .content_hash(&VaultPath::new(&path)?)
        .await?)
}

/// Keeps `pages` as the searchable text of the file at `path` (issue #94),
/// extracted from the content with `hash`.
#[tauri::command]
pub async fn set_text(
    open: tauri::State<'_, OpenVault>,
    path: String,
    pages: Vec<String>,
    hash: String,
) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault
        .set_text(&VaultPath::new(&path)?, pages, &hash)
        .await?)
}

/// Drops everything extracted for `document_type` (issue #94).
#[tauri::command]
pub async fn clear_text(open: tauri::State<'_, OpenVault>, document_type: String) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault.clear_text(&document_type).await?)
}

/// Every note with its title and aliases, sorted by path, from the index.
#[tauri::command]
pub async fn list_notes(open: tauri::State<'_, OpenVault>) -> Result<Vec<NoteSummary>> {
    Ok(opened(&*open.0.lock().await)?.list_notes())
}

/// The notes that link to the note at `path`, sorted by path (issue #65):
/// every note whose links resolve to it.
#[tauri::command]
pub async fn backlinks(open: tauri::State<'_, OpenVault>, path: String) -> Result<Vec<VaultPath>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.backlinks(&VaultPath::new(&path)?).await?)
}

/// The cells of spreadsheets that link to the note or file at `path`.
#[tauri::command]
pub async fn sheet_backlinks(
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<Vec<SheetBacklink>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.sheet_backlinks(&VaultPath::new(&path)?))
}

/// The spreadsheets whose links could not be read, and why.
#[tauri::command]
pub async fn unread_spreadsheets(
    open: tauri::State<'_, OpenVault>,
) -> Result<Vec<UnreadSpreadsheet>> {
    Ok(opened(&*open.0.lock().await)?.unread_spreadsheets())
}

/// The folders and files that could not be read, and why.
#[tauri::command]
pub async fn unreadable(open: tauri::State<'_, OpenVault>) -> Result<Vec<Unreadable>> {
    Ok(opened(&*open.0.lock().await)?.unreadable())
}

/// The notes that import, include or embed `path` directly (ADR-0024,
/// issue #68), sorted by path. Empty when none do.
#[tauri::command]
pub async fn used_by(open: tauri::State<'_, OpenVault>, path: String) -> Result<Vec<VaultPath>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.used_by(&VaultPath::new(&path)?))
}

/// Every note that depends on `path` directly or transitively (issue #68,
/// for re-rendering after an edit). Sorted, without duplicates, never
/// `path` itself.
#[tauri::command]
pub async fn dependents(open: tauri::State<'_, OpenVault>, path: String) -> Result<Vec<VaultPath>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.dependents(&VaultPath::new(&path)?))
}

/// The bytes of the file at `path` (issue #68): any indexed note or file,
/// as a binary response (`tauri::ipc::Response`, an `ArrayBuffer` to the
/// webview, as `system_font_family` returns). Fails with `NotFound` — which
/// `@rocky/client/tauri` resolves to `null` — when the path is not in the
/// index or storage no longer holds it. `.rocky/` and ignored files are
/// never read.
#[tauri::command]
pub async fn read_file(
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<tauri::ipc::Response> {
    let vault = open.0.lock().await;
    match opened(&vault)?.read_file(&VaultPath::new(&path)?).await? {
        Some(bytes) => Ok(tauri::ipc::Response::new(bytes)),
        None => Err(CommandError::new(
            "NotFound",
            format!("\"{path}\" is not in the vault"),
        )),
    }
}

/// Opens an indexed non-note file in its system application (issue #78).
/// Resolving the path through the open vault keeps ignored paths and paths
/// outside the vault from reaching the opener.
#[tauri::command]
pub async fn open_file(
    app: tauri::AppHandle,
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<()> {
    let path = VaultPath::new(&path)?;
    let full = {
        let vault = open.0.lock().await;
        let vault = opened(&vault)?;
        if vault.kind(&path) != Some(NodeKind::File) {
            return Err(CommandError::new(
                "NotFound",
                format!("\"{path}\" is not an indexed non-note file"),
            ));
        }
        path.segments()
            .fold(vault.storage().root().to_path_buf(), |full, segment| {
                full.join(segment)
            })
    };
    app.opener()
        .open_path(full.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| CommandError::new("Storage", format!("\"{path}\": {error}")))
}

/// A [`rocky_core::LinkRewrite`] over the wire (issue #67): camelCase, with
/// the byte range as `from`/`to`, the shape `@rocky/client/tauri` expects.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RewriteDto {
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
pub struct ChildNoteDto {
    path: String,
    parent: String,
    rewrites: Vec<RewriteDto>,
}

impl From<rocky_core::ChildNote> for ChildNoteDto {
    fn from(child: rocky_core::ChildNote) -> Self {
        Self {
            path: child.path.to_string(),
            parent: child.parent.to_string(),
            rewrites: child.rewrites.iter().map(RewriteDto::from).collect(),
        }
    }
}

/// A [`rocky_core::DrawingConversion`] over the wire.
#[derive(Serialize)]
pub struct DrawingConversionDto {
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
#[tauri::command]
pub async fn rename_rewrites(
    open: tauri::State<'_, OpenVault>,
    path: String,
    name: String,
) -> Result<Vec<RewriteDto>> {
    let vault = open.0.lock().await;
    let rewrites = opened(&vault)?
        .rename_rewrites(&VaultPath::new(&path)?, &name)
        .await?;
    Ok(rewrites.iter().map(RewriteDto::from).collect())
}

/// The link rewrites moving the note, file or folder at `path` into
/// `folder` would make (issue #67): planned, not applied — see
/// `apply_link_rewrites`.
#[tauri::command]
pub async fn move_rewrites(
    open: tauri::State<'_, OpenVault>,
    path: String,
    folder: String,
) -> Result<Vec<RewriteDto>> {
    let vault = open.0.lock().await;
    let rewrites = opened(&vault)?
        .move_rewrites(&VaultPath::new(&path)?, &VaultPath::new(&folder)?)
        .await?;
    Ok(rewrites.iter().map(RewriteDto::from).collect())
}

/// Applies `rewrites` (from `rename_rewrites` or `move_rewrites`, issue
/// #67): each note's links are rewritten in place; stale ones are skipped.
#[tauri::command]
pub async fn apply_link_rewrites(
    open: tauri::State<'_, OpenVault>,
    rewrites: Vec<RewriteDto>,
) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let rewrites: Vec<rocky_core::LinkRewrite> = rewrites
        .into_iter()
        .map(rocky_core::LinkRewrite::try_from)
        .collect::<std::result::Result<_, _>>()?;
    vault.apply_link_rewrites(&rewrites).await?;
    Ok(())
}

/// Creates an empty note named `name` as a child of `parent`, a folder or
/// any note (a plain note `X.typ` first becomes `X/X.typ`); resolves to the
/// new note, where the parent is now and the link rewrites its move calls for.
#[tauri::command]
pub async fn create_child_note(
    open: tauri::State<'_, OpenVault>,
    parent: String,
    name: String,
) -> Result<ChildNoteDto> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault
        .create_child_note(&VaultPath::new(&parent)?, &name)
        .await?
        .into())
}

/// What converting the Obsidian drawing at `path` to `drawing` would do
/// (ADR-0038).
#[tauri::command]
pub async fn drawing_conversion(
    open: tauri::State<'_, OpenVault>,
    path: String,
    drawing: String,
) -> Result<DrawingConversionDto> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?
        .drawing_conversion(&VaultPath::new(&path)?, &drawing)
        .await?
        .into())
}

/// Converts the Obsidian drawing at `path`, whose content hash is `hash`, to
/// `drawing`; resolves to the new file's path.
#[tauri::command]
pub async fn convert_drawing(
    open: tauri::State<'_, OpenVault>,
    path: String,
    hash: String,
    drawing: String,
) -> Result<String> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    let made = vault
        .convert_drawing(&VaultPath::new(&path)?, &hash, &drawing)
        .await?;
    Ok(made.as_str().to_owned())
}

/// The open vault's workspace settings.
#[tauri::command]
pub async fn read_settings(open: tauri::State<'_, OpenVault>) -> Result<Settings> {
    Ok(opened(&*open.0.lock().await)?.settings().clone())
}

/// Whether the open vault has saved settings; a vault without them is being
/// opened for the first time (issue #106).
#[tauri::command]
pub async fn has_settings(open: tauri::State<'_, OpenVault>) -> Result<bool> {
    Ok(opened(&*open.0.lock().await)?.has_settings())
}

/// Saves and applies the open vault's workspace settings.
#[tauri::command]
pub async fn write_settings(open: tauri::State<'_, OpenVault>, settings: Settings) -> Result<()> {
    let mut vault = open.0.lock().await;
    let vault = vault.as_mut().ok_or_else(no_vault)?;
    Ok(vault.write_settings(settings).await?)
}

/// The CSS files in `.rocky/snippets/`, sorted by name (issue #72).
#[tauri::command]
pub async fn list_snippets(open: tauri::State<'_, OpenVault>) -> Result<Vec<Snippet>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.list_snippets().await?)
}

/// The folders in `.rocky/plugins/` (issue #91); empty until the vault allows
/// third-party plugins.
#[tauri::command]
pub async fn list_plugins(open: tauri::State<'_, OpenVault>) -> Result<Vec<PluginFolder>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.list_plugins().await?)
}

/// The text of a file in a third-party plugin's folder (issue #91), if any.
#[tauri::command]
pub async fn read_plugin_file(
    open: tauri::State<'_, OpenVault>,
    id: String,
    path: String,
) -> Result<Option<String>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.read_plugin_file(&id, &path).await?)
}

/// The window layout kept in `.rocky/layout.json` (issue #87), if any.
#[tauri::command]
pub async fn read_layout(open: tauri::State<'_, OpenVault>) -> Result<Option<String>> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.read_layout().await?)
}

/// Saves the window layout in `.rocky/layout.json`.
#[tauri::command]
pub async fn write_layout(open: tauri::State<'_, OpenVault>, layout: String) -> Result<()> {
    let vault = open.0.lock().await;
    Ok(opened(&vault)?.write_layout(&layout).await?)
}

/// The recently opened vaults, most recent first.
#[tauri::command]
pub fn recent_vaults(recent: tauri::State<'_, RecentVaults>) -> Vec<VaultRef> {
    recent
        .list()
        .into_iter()
        .map(|path| VaultRef::Folder { path })
        .collect()
}

/// Takes `vault` off the recent vaults and leaves its files alone. One the user
/// left while it was opening no longer opens, which would list it again.
#[tauri::command]
pub fn remove_recent_vault(
    open: tauri::State<'_, OpenVault>,
    recent: tauri::State<'_, RecentVaults>,
    vault: VaultRef,
) -> Result<()> {
    let VaultRef::Folder { path } = vault else {
        return Err(CommandError::new(
            "InvalidPath",
            "Browser vaults are not available in the desktop app",
        ));
    };
    open.3.fetch_add(1, Ordering::SeqCst);
    recent
        .remove(&path)
        .map_err(|error| CommandError::new("Storage", error.to_string()))
}

/// The vault to start in: the one opened last, if any.
#[tauri::command]
pub fn last_vault(recent: tauri::State<'_, RecentVaults>) -> Option<VaultRef> {
    recent.last().map(|path| VaultRef::Folder { path })
}

/// Asks the user for a folder with the system dialog; `None` when they
/// cancel. Called from here rather than the webview, so the webview needs
/// no dialog permission.
#[tauri::command]
pub async fn pick_vault_folder(app: tauri::AppHandle) -> Result<Option<VaultRef>> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let picked = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_title("Open a folder as a vault")
                .blocking_pick_folder()
        })
        .await
        .map_err(|error| CommandError::new("Unknown", error.to_string()))?;
        picked
            .map(|folder| {
                folder
                    .into_path()
                    // Spelled as the recent vaults list it, so the app can
                    // tell that both are one vault. Opening says what is wrong.
                    .map(|path| std::fs::canonicalize(&path).unwrap_or(path))
                    .map(|path| VaultRef::Folder { path })
                    .map_err(|error| CommandError::new("Storage", error.to_string()))
            })
            .transpose()
    }
    #[cfg(mobile)]
    {
        // The Android folder picker blocks until it is answered, so it runs
        // where blocking is allowed; the plugin itself lives in
        // `crates/rocky-folder-picker`.
        Ok(
            tauri::async_runtime::spawn_blocking(move || rocky_folder_picker::pick_folder(&app))
                .await
                .map_err(|error| CommandError::new("Unknown", error.to_string()))?
                .map_err(|error| CommandError::new(pick_error_code(&error), error.to_string()))?
                .map(|path| VaultRef::Folder { path: path.into() }),
        )
    }
}

/// The client error code for a folder-picker failure. The codes are the
/// client's `ClientErrorCode` (`packages/client/src/types.ts`); keep the two
/// in step. Only the mobile picker produces these errors, but the mapping is
/// pure logic, so it compiles under test everywhere.
#[cfg(any(mobile, test))]
fn pick_error_code(error: &rocky_folder_picker::PickError) -> &'static str {
    match error {
        // The picker answered, but the folder cannot be a vault.
        rocky_folder_picker::PickError::Unusable(_) => "InvalidPath",
        // The user did not grant all-files access (Android 11+).
        rocky_folder_picker::PickError::PermissionDenied(_) => "PermissionDenied",
        // The picker never answered.
        rocky_folder_picker::PickError::Unavailable(_) => "Unknown",
    }
}

fn opened(vault: &Option<Vault<FolderStorage>>) -> Result<&Vault<FolderStorage>> {
    vault.as_ref().ok_or_else(no_vault)
}

fn no_vault() -> CommandError {
    CommandError::new("NoVault", "No vault is open")
}

#[cfg(test)]
mod tests {
    use rocky_core::{Error, NameProblem, VaultPath};

    use super::{CommandError, pick_error_code};

    fn code(error: Error) -> &'static str {
        CommandError::from(error).code
    }

    #[test]
    fn a_folder_picker_failure_reaches_the_webview_as_its_client_code() {
        assert_eq!(
            pick_error_code(&rocky_folder_picker::PickError::Unusable("x".into())),
            "InvalidPath"
        );
        assert_eq!(
            pick_error_code(&rocky_folder_picker::PickError::PermissionDenied(
                "x".into()
            )),
            "PermissionDenied"
        );
        assert_eq!(
            pick_error_code(&rocky_folder_picker::PickError::Unavailable("x".into())),
            "Unknown"
        );
    }

    #[test]
    fn every_core_error_reaches_the_webview_as_its_client_code() {
        let path = VaultPath::new("Ideas.typ").unwrap();
        assert_eq!(code(Error::InvalidPath("/".into())), "InvalidPath");
        assert_eq!(code(Error::NotFound(path.clone())), "NotFound");
        assert_eq!(code(Error::NotANote(path.clone())), "NotANote");
        assert_eq!(
            code(Error::InvalidProperties("x".into())),
            "InvalidProperties"
        );
        assert_eq!(code(Error::Storage("x".into())), "Storage");
        let problem = NameProblem::of("a/b").unwrap();
        assert_eq!(
            code(Error::InvalidName {
                name: "a/b".into(),
                problem
            }),
            "InvalidName"
        );
        assert_eq!(code(Error::AlreadyExists(path.clone())), "AlreadyExists");
        assert_eq!(
            code(Error::DuplicateName {
                name: "Ideas".into(),
                existing: path
            }),
            "DuplicateName"
        );
        assert_eq!(
            code(Error::UnknownNoteType("markdown".into())),
            "UnknownNoteType"
        );
    }
}
