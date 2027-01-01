//! The vault core, running natively (ADR-0016): `rocky-core` on a folder on
//! the device, served to the webview as commands. `@rocky/client/tauri` is
//! the other side of these commands; keep the two in step.

use std::path::PathBuf;

use rocky_core::{
    FolderChanges, FolderDetails, FolderStorage, Heading, IndexDelta, MadeFile, NodeKind,
    NoteInEditor, NoteSummary, PluginFolder, PropertyHiding, PropertyType, PropertyTypes,
    PropertyUse, ResolvedLink, SearchResult, Settings, SheetBacklink, Snippet, TemplateInsertion,
    TemplateValues, TrashEntry, UnreadLinks, Unreadable, Vault, VaultPath,
};
use serde::{Deserialize, Serialize};
use tauri::Emitter as _;
#[cfg(mobile)]
use tauri_plugin_opener::OpenerExt as _;

use crate::open_vault::{OpenVault, Tell};
use crate::recent::RecentVaults;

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
    /// What the file holds, for a save refused as it changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}

impl CommandError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            text: None,
        }
    }

    #[cfg(desktop)]
    pub fn code(&self) -> &'static str {
        self.code
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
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
            Error::InvalidWord(_) => "InvalidWord",
            Error::Storage(_) => "Storage",
            Error::InvalidName { .. } => "InvalidName",
            Error::AlreadyExists(_) => "AlreadyExists",
            Error::DuplicateName { .. } => "DuplicateName",
            Error::UnknownNoteType(_) => "UnknownNoteType",
            Error::InvalidTemplate { .. } => "InvalidTemplate",
            Error::LinksNotUpdated { .. } => "LinksNotUpdated",
        };
        Self::new(code, error.to_string())
    }
}

pub type Result<T> = std::result::Result<T, CommandError>;

/// Emits `vault-changed` with what changes in the vault outside Rocky; whether
/// there is still a window for it.
pub fn teller(app: tauri::AppHandle) -> impl Tell {
    move |delta: &IndexDelta| app.emit("vault-changed", delta).is_ok()
}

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
    let path = open.open(&path, teller(app)).await?;
    Ok(recent.record(path).err().map(|error| error.to_string()))
}

/// The open vault's folder tree: what changed in it since the revision
/// `since`, or all of it.
#[tauri::command]
pub async fn vault_tree(
    open: tauri::State<'_, OpenVault>,
    since: Option<String>,
) -> Result<tauri::ipc::Response> {
    let changes = open.tree(since.as_deref()).await?;
    Ok(tauri::ipc::Response::new(changes))
}

/// The text of the note at `path`.
#[tauri::command]
pub async fn read_note(open: tauri::State<'_, OpenVault>, path: String) -> Result<String> {
    let vault = open.turn("readNote").await?;
    Ok(vault.read_note(&VaultPath::new(&path)?).await?)
}

/// Fails when the file at `path` no longer has the text `base` that a save was
/// made on, and gives the text it has: another window, or another program, saved
/// it. A file that is gone has nothing to be written over.
async fn still_on(
    vault: &Vault<FolderStorage>,
    path: &VaultPath,
    base: Option<&str>,
) -> Result<()> {
    let Some(base) = base else { return Ok(()) };
    let Some(bytes) = vault.read_file(path).await? else {
        return Ok(());
    };
    // As the app reads it: a byte order mark is no part of the text.
    let text = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    if text == base.as_bytes() {
        return Ok(());
    }
    let text = std::str::from_utf8(text)
        .map_err(|_| CommandError::new("Storage", format!("\"{path}\" is no longer UTF-8 text")))?;
    Err(CommandError {
        text: Some(text.to_owned()),
        ..changed(path)
    })
}

/// Fails when the file at `path` no longer has the bytes `base` that a save was
/// made on, as [`still_on`] does for a text.
async fn still_has(
    vault: &Vault<FolderStorage>,
    path: &VaultPath,
    base: Option<&[u8]>,
) -> Result<()> {
    let Some(base) = base else { return Ok(()) };
    match vault.read_file(path).await? {
        Some(bytes) if bytes != base => Err(changed(path)),
        _ => Ok(()),
    }
}

fn changed(path: &VaultPath) -> CommandError {
    CommandError::new("Changed", format!("\"{path}\" changed since it was read"))
}

/// Saves `text` as the note at `path`, creating it when needed. With `base`, only
/// over that text.
#[tauri::command]
pub async fn write_note(
    open: tauri::State<'_, OpenVault>,
    path: String,
    text: String,
    base: Option<String>,
) -> Result<()> {
    let mut vault = open.turn("writeNote").await?;
    let path = VaultPath::new(&path)?;
    still_on(&vault, &path, base.as_deref()).await?;
    Ok(vault.write_note(&path, &text).await?)
}

/// Saves `text` as the existing file at `path` (issue #92): code and other
/// text files. Never creates the file. With `base`, only over that text.
#[tauri::command]
pub async fn write_file(
    open: tauri::State<'_, OpenVault>,
    path: String,
    text: String,
    base: Option<String>,
) -> Result<()> {
    let mut vault = open.turn("writeFile").await?;
    let path = VaultPath::new(&path)?;
    still_on(&vault, &path, base.as_deref()).await?;
    Ok(vault.write_text(&path, &text).await?)
}

/// Saves `bytes` (base64: Tauri's raw request bodies do not reach Android) as
/// the existing file at `path`: a plugin's binary file, such as a
/// spreadsheet's `.xlsx`. Never creates the file. With `base` (base64 too), only
/// over those bytes.
#[tauri::command]
pub async fn write_file_bytes(
    open: tauri::State<'_, OpenVault>,
    path: String,
    bytes: String,
    base: Option<String>,
) -> Result<()> {
    use base64::Engine as _;
    let decoded = |text: String| {
        base64::engine::general_purpose::STANDARD
            .decode(text)
            .map_err(|error| {
                CommandError::new("Unknown", format!("The bytes are not base64: {error}"))
            })
    };
    let bytes = decoded(bytes)?;
    let base = base.map(decoded).transpose()?;
    let mut vault = open.turn("writeFileBytes").await?;
    let path = VaultPath::new(&path)?;
    still_has(&vault, &path, base.as_deref()).await?;
    Ok(vault.write_file(&path, &bytes).await?)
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
    let mut vault = open.turn("createFile").await?;
    let path = vault
        .create_file(&VaultPath::new(&folder)?, &name, text.as_bytes())
        .await?;
    Ok(path.as_str().to_owned())
}

/// Copies the note or file at `path` next to it, under the first free numbered
/// name; resolves to the copy's path.
#[tauri::command]
pub async fn copy_file(open: tauri::State<'_, OpenVault>, path: String) -> Result<String> {
    let mut vault = open.turn("copyFile").await?;
    let copy = vault.copy_file(&VaultPath::new(&path)?).await?;
    Ok(copy.as_str().to_owned())
}

/// Creates a file named `name` (without its extension) in `folder` from the
/// file `template`, its `{{ name }}` marks filled in; `now` is the user's local
/// time, `2026-12-24T14:30:05`, and `values` the JSON object that the template's
/// script printed. Resolves to its path and where the cursor goes.
#[tauri::command]
pub async fn create_from_template(
    open: tauri::State<'_, OpenVault>,
    template: String,
    folder: String,
    name: String,
    now: String,
    values: Option<String>,
) -> Result<MadeFile> {
    let mut vault = open.turn("createFromTemplate").await?;
    let (template, folder) = (VaultPath::new(&template)?, VaultPath::new(&folder)?);
    let values = template_values(&now, values.as_deref())?;
    let made = vault.create_from_template(&template, &folder, &name, &values);
    Ok(made.await?)
}

/// Fails as making the file `name` from `template` in `place`, a folder or a
/// note, would for its name: before the template's script asks anything.
#[tauri::command]
pub async fn check_from_template(
    open: tauri::State<'_, OpenVault>,
    template: String,
    place: String,
    name: String,
) -> Result<()> {
    let vault = open.turn("checkFromTemplate").await?;
    let (template, place) = (VaultPath::new(&template)?, VaultPath::new(&place)?);
    Ok(vault.check_from_template(&template, &place, &name).await?)
}

fn template_values(now: &str, printed: Option<&str>) -> Result<TemplateValues> {
    let values = TemplateValues::at(now)?;
    Ok(match printed {
        Some(json) => values.with_json(json)?,
        None => values,
    })
}

/// What puts the note `template` in `note`, which is being edited; `now` and
/// `values` as for [`create_from_template`]. It changes nothing.
#[tauri::command]
pub async fn insert_template(
    open: tauri::State<'_, OpenVault>,
    template: String,
    note: NoteInEditor,
    now: String,
    values: Option<String>,
) -> Result<TemplateInsertion> {
    let vault = open.turn("insertTemplate").await?;
    let template = VaultPath::new(&template)?;
    let values = template_values(&now, values.as_deref())?;
    Ok(vault.insert_template(&template, &note, &values).await?)
}

/// The template that a new note in the folder at `place`, or inside the note
/// there, starts from, by the folders' settings (ADR-0043).
#[tauri::command]
pub async fn new_note_template(
    open: tauri::State<'_, OpenVault>,
    place: String,
    document_type: Option<String>,
) -> Result<Option<String>> {
    let vault = open.turn("newNoteTemplate").await?;
    let of = document_type.map(rocky_core::DocumentType::new);
    let place = VaultPath::new(&place)?;
    let template = vault.new_note_template(&place, of.as_ref()).await?;
    Ok(template.map(|path| path.as_str().to_owned()))
}

/// The settings of `folder` (ADR-0043), as its file is now.
#[tauri::command]
pub async fn folder_settings(
    open: tauri::State<'_, OpenVault>,
    folder: String,
) -> Result<FolderDetails> {
    let vault = open.turn("folderSettings").await?;
    Ok(vault.folder_settings(&VaultPath::new(&folder)?).await?)
}

/// Changes the settings of `folder` and leaves the rest of its file as it is.
#[tauri::command]
pub async fn change_folder_settings(
    open: tauri::State<'_, OpenVault>,
    folder: String,
    changes: FolderChanges,
) -> Result<()> {
    let mut vault = open.turn("changeFolderSettings").await?;
    let folder = VaultPath::new(&folder)?;
    Ok(vault.change_folder_settings(&folder, &changes).await?)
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
    let mut vault = open.turn("createNote").await?;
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
    let mut vault = open.turn("createFolder").await?;
    let path = vault
        .create_folder(&VaultPath::new(&folder)?, &name)
        .await?;
    Ok(path.as_str().to_owned())
}

/// Renames a note, file or folder, returning its new path. Notes and files take
/// a name without their extension.
#[tauri::command]
pub async fn rename(
    open: tauri::State<'_, OpenVault>,
    path: String,
    name: String,
) -> Result<String> {
    let mut vault = open.turn("rename").await?;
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
    let mut vault = open.turn("moveTo").await?;
    let moved = vault
        .move_to(&VaultPath::new(&path)?, &VaultPath::new(&folder)?)
        .await?;
    Ok(moved.as_str().to_owned())
}

/// Moves the note, file or folder at `path` to the trash.
#[tauri::command]
pub async fn trash(open: tauri::State<'_, OpenVault>, path: String) -> Result<()> {
    let mut vault = open.turn("trash").await?;
    Ok(vault.trash(&VaultPath::new(&path)?).await?)
}

/// Shows a file or folder in another folder or note too (ADR-0043).
#[tauri::command]
pub async fn add_clone(
    open: tauri::State<'_, OpenVault>,
    path: String,
    place: String,
) -> Result<ChildNoteDto> {
    let mut vault = open.turn("addClone").await?;
    Ok(vault
        .add_clone(&VaultPath::new(&path)?, &VaultPath::new(&place)?)
        .await?
        .into())
}

/// Removes a clone position: its entry in the folder's settings.
#[tauri::command]
pub async fn remove_clone(
    open: tauri::State<'_, OpenVault>,
    path: String,
    parent: String,
) -> Result<()> {
    let mut vault = open.turn("removeClone").await?;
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
    let vault = open.turn("trashed").await?;
    Ok(Trash {
        system: vault.uses_system_trash(),
        entries: vault.trashed().await?,
    })
}

/// Moves the fallback-trash entry at `path` back to its original path;
/// resolves to that path.
#[tauri::command]
pub async fn restore(open: tauri::State<'_, OpenVault>, path: String) -> Result<String> {
    let mut vault = open.turn("restore").await?;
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
    let vault = open.turn("resolveLink").await?;
    Ok(vault.resolve_link(&VaultPath::new(&from)?, &target))
}

/// The target a new link to `path`, written in the note at `from`, should
/// carry, in the workspace setting's style (ADR-0021).
#[tauri::command]
pub async fn link_target(
    open: tauri::State<'_, OpenVault>,
    from: String,
    path: String,
) -> Result<String> {
    let vault = open.turn("linkTarget").await?;
    Ok(vault.link_target(&VaultPath::new(&from)?, &VaultPath::new(&path)?))
}

/// The headings in the note at `path`: each `=` heading, with its text and,
/// when it has one, its Typst label (issue #63).
#[tauri::command]
pub async fn note_headings(
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<Vec<Heading>> {
    let vault = open.turn("noteHeadings").await?;
    Ok(vault.note_headings(&VaultPath::new(&path)?))
}

/// Searches every note's content for `query`, case-insensitively (issue
/// #71). Matching notes carry each matching line as context.
#[tauri::command]
pub async fn search(open: tauri::State<'_, OpenVault>, query: String) -> Result<Vec<SearchResult>> {
    let vault = open.turn("search").await?;
    Ok(vault.search(&query).await?)
}

/// The files of `document_type` whose text a plugin has yet to extract for
/// search, or whose file changed since (issue #94).
#[tauri::command]
pub async fn pending_text(
    open: tauri::State<'_, OpenVault>,
    document_type: String,
) -> Result<Vec<VaultPath>> {
    let vault = open.turn("pendingText").await?;
    Ok(vault.pending_text(&document_type))
}

/// What tells the content the file at `path` has now from any other, for
/// `set_text`.
#[tauri::command]
pub async fn content_hash(
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<Option<String>> {
    let vault = open.turn("contentHash").await?;
    Ok(vault.content_hash(&VaultPath::new(&path)?).await?)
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
    let mut vault = open.turn("setText").await?;
    Ok(vault
        .set_text(&VaultPath::new(&path)?, pages, &hash)
        .await?)
}

/// Drops everything extracted for `document_type` (issue #94).
#[tauri::command]
pub async fn clear_text(open: tauri::State<'_, OpenVault>, document_type: String) -> Result<()> {
    let mut vault = open.turn("clearText").await?;
    Ok(vault.clear_text(&document_type).await?)
}

/// Every note with its title and aliases, sorted by path, from the index.
#[tauri::command]
pub async fn list_notes(open: tauri::State<'_, OpenVault>) -> Result<Vec<NoteSummary>> {
    Ok(open.turn("listNotes").await?.list_notes())
}

/// Each property key with its values and how many notes use them.
#[tauri::command]
pub async fn list_properties(open: tauri::State<'_, OpenVault>) -> Result<Vec<PropertyUse>> {
    Ok(open.turn("listProperties").await?.list_properties())
}

/// The type of each property key in the vault (issue #155), and when it is hidden.
#[tauri::command]
pub async fn property_types(open: tauri::State<'_, OpenVault>) -> Result<Vec<PropertyTypes>> {
    Ok(open.turn("propertyTypes").await?.property_types().await?)
}

/// Chooses the type of a property for every note.
#[tauri::command]
pub async fn set_property_type(
    open: tauri::State<'_, OpenVault>,
    key: String,
    r#type: Option<PropertyType>,
) -> Result<()> {
    let mut vault = open.turn("setPropertyType").await?;
    Ok(vault.set_property_type(&key, r#type).await?)
}

/// Hides a property in every note, or shows it (issue #156).
#[tauri::command]
pub async fn set_property_hidden(
    open: tauri::State<'_, OpenVault>,
    key: String,
    hidden: Option<PropertyHiding>,
) -> Result<()> {
    let mut vault = open.turn("setPropertyHidden").await?;
    Ok(vault.set_property_hidden(&key, hidden).await?)
}

/// The words the user added to the vault's spelling (issue #163).
#[tauri::command]
pub async fn read_dictionary(open: tauri::State<'_, OpenVault>) -> Result<Vec<String>> {
    Ok(open.turn("readDictionary").await?.read_dictionary().await?)
}

/// Adds a word to them.
#[tauri::command]
pub async fn add_word(open: tauri::State<'_, OpenVault>, word: String) -> Result<()> {
    Ok(open.turn("addWord").await?.add_word(&word).await?)
}

/// Takes a word out of them.
#[tauri::command]
pub async fn remove_word(open: tauri::State<'_, OpenVault>, word: String) -> Result<()> {
    Ok(open.turn("removeWord").await?.remove_word(&word).await?)
}

/// The notes that link to the note at `path`, sorted by path (issue #65):
/// every note whose links resolve to it.
#[tauri::command]
pub async fn backlinks(open: tauri::State<'_, OpenVault>, path: String) -> Result<Vec<VaultPath>> {
    let vault = open.turn("backlinks").await?;
    Ok(vault.backlinks(&VaultPath::new(&path)?).await?)
}

/// The cells of spreadsheets that link to the note or file at `path`.
#[tauri::command]
pub async fn sheet_backlinks(
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<Vec<SheetBacklink>> {
    let vault = open.turn("sheetBacklinks").await?;
    Ok(vault.sheet_backlinks(&VaultPath::new(&path)?))
}

/// The spreadsheets and notes whose links could not be read, and why.
#[tauri::command]
pub async fn unread_links(open: tauri::State<'_, OpenVault>) -> Result<Vec<UnreadLinks>> {
    Ok(open.turn("unreadLinks").await?.unread_links())
}

/// The folders and files that could not be read, and why.
#[tauri::command]
pub async fn unreadable(open: tauri::State<'_, OpenVault>) -> Result<Vec<Unreadable>> {
    Ok(open.turn("unreadable").await?.unreadable())
}

/// The notes that import, include or embed `path` directly (ADR-0024,
/// issue #68), sorted by path. Empty when none do.
#[tauri::command]
pub async fn used_by(open: tauri::State<'_, OpenVault>, path: String) -> Result<Vec<VaultPath>> {
    let vault = open.turn("usedBy").await?;
    Ok(vault.used_by(&VaultPath::new(&path)?))
}

/// Every note that depends on `path` directly or transitively (issue #68,
/// for re-rendering after an edit). Sorted, without duplicates, never
/// `path` itself.
#[tauri::command]
pub async fn dependents(open: tauri::State<'_, OpenVault>, path: String) -> Result<Vec<VaultPath>> {
    let vault = open.turn("dependents").await?;
    Ok(vault.dependents(&VaultPath::new(&path)?))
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
    let vault = open.turn("readFile").await?;
    match vault.read_file(&VaultPath::new(&path)?).await? {
        Some(bytes) => Ok(tauri::ipc::Response::new(bytes)),
        None => Err(CommandError::new(
            "NotFound",
            format!("\"{path}\" is not in the vault"),
        )),
    }
}

/// Opens an indexed note or file in its system application (issues #78, #144).
#[tauri::command]
pub async fn open_file(
    app: tauri::AppHandle,
    open: tauri::State<'_, OpenVault>,
    path: String,
) -> Result<()> {
    let path = VaultPath::new(&path)?;
    let full = {
        let vault = open.turn("openFile").await?;
        if vault.kind(&path) == Some(NodeKind::Folder) {
            return Err(CommandError::new(
                "NotFound",
                format!("\"{path}\" is a folder"),
            ));
        }
        on_device(&vault, &path)?
    };
    #[cfg(mobile)]
    return app
        .opener()
        .open_path(full.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| CommandError::new("Storage", format!("\"{path}\": {error}")));
    #[cfg(desktop)]
    {
        let _ = app;
        off_thread(move || crate::system_apps::open(&full)).await
    }
}

/// Shows an indexed note, file or folder in the system's file manager (issue
/// #144).
#[cfg(desktop)]
#[tauri::command]
pub async fn show_in_explorer(open: tauri::State<'_, OpenVault>, path: String) -> Result<()> {
    let path = VaultPath::new(&path)?;
    let full = on_device(&*open.turn("showInExplorer").await?, &path)?;
    off_thread(move || crate::system_apps::show(&full)).await
}

/// Where what is at `path` is on the device. Only what the open vault lists:
/// ignored paths and paths outside the vault never reach the system's programs.
pub fn on_device(vault: &Vault<FolderStorage>, path: &VaultPath) -> Result<PathBuf> {
    if vault.kind(path).is_none() {
        return Err(CommandError::new(
            "NotFound",
            format!("\"{path}\" is not in the vault"),
        ));
    }
    let root = vault.storage().root().to_path_buf();
    Ok(path.segments().fold(root, |full, name| full.join(name)))
}

/// Runs `ask`, which waits for the system, where nothing else waits for it.
#[cfg(desktop)]
async fn off_thread(
    ask: impl FnOnce() -> std::result::Result<(), String> + Send + 'static,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(ask)
        .await
        .map_err(|error| CommandError::new("Unknown", error.to_string()))?
        .map_err(|message| CommandError::new("Storage", message))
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
    let vault = open.turn("renameRewrites").await?;
    let rewrites = vault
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
    let vault = open.turn("moveRewrites").await?;
    let rewrites = vault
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
    let mut vault = open.turn("applyLinkRewrites").await?;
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
/// With `template`, the note is made from that, as `create_from_template` does.
#[tauri::command]
pub async fn create_child_note(
    open: tauri::State<'_, OpenVault>,
    parent: String,
    name: String,
    template: Option<String>,
    now: Option<String>,
    values: Option<String>,
) -> Result<ChildNoteDto> {
    let mut vault = open.turn("createChildNote").await?;
    let parent = VaultPath::new(&parent)?;
    let template = match template {
        Some(template) => Some((
            VaultPath::new(&template)?,
            template_values(&now.unwrap_or_default(), values.as_deref())?,
        )),
        None => None,
    };
    let template = template.as_ref().map(|(path, values)| (path, values));
    Ok(vault
        .create_child_note_from(&parent, &name, template)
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
    let vault = open.turn("drawingConversion").await?;
    Ok(vault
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
    let mut vault = open.turn("convertDrawing").await?;
    let made = vault
        .convert_drawing(&VaultPath::new(&path)?, &hash, &drawing)
        .await?;
    Ok(made.as_str().to_owned())
}

/// The open vault's workspace settings.
#[tauri::command]
pub async fn read_settings(open: tauri::State<'_, OpenVault>) -> Result<Settings> {
    Ok(open.turn("readSettings").await?.settings().clone())
}

/// Whether the open vault has saved settings; a vault without them is being
/// opened for the first time (issue #106).
#[tauri::command]
pub async fn has_settings(open: tauri::State<'_, OpenVault>) -> Result<bool> {
    Ok(open.turn("hasSettings").await?.has_settings())
}

/// Saves and applies the open vault's workspace settings.
#[tauri::command]
pub async fn write_settings(open: tauri::State<'_, OpenVault>, settings: Settings) -> Result<()> {
    let mut vault = open.turn("writeSettings").await?;
    Ok(vault.write_settings(settings).await?)
}

/// The CSS files in `.rocky/snippets/`, sorted by name (issue #72).
#[tauri::command]
pub async fn list_snippets(open: tauri::State<'_, OpenVault>) -> Result<Vec<Snippet>> {
    let vault = open.turn("listSnippets").await?;
    Ok(vault.list_snippets().await?)
}

/// The folders in `.rocky/plugins/` (issue #91); empty until the vault allows
/// third-party plugins.
#[tauri::command]
pub async fn list_plugins(open: tauri::State<'_, OpenVault>) -> Result<Vec<PluginFolder>> {
    let vault = open.turn("listPlugins").await?;
    Ok(vault.list_plugins().await?)
}

/// The text of a file in a third-party plugin's folder (issue #91), if any.
#[tauri::command]
pub async fn read_plugin_file(
    open: tauri::State<'_, OpenVault>,
    id: String,
    path: String,
) -> Result<Option<String>> {
    let vault = open.turn("readPluginFile").await?;
    Ok(vault.read_plugin_file(&id, &path).await?)
}

/// The window layout kept in `.rocky/layout.json` (issue #87), if any.
#[tauri::command]
pub async fn read_layout(open: tauri::State<'_, OpenVault>) -> Result<Option<String>> {
    let vault = open.turn("readLayout").await?;
    Ok(vault.read_layout().await?)
}

/// Saves the window layout in `.rocky/layout.json`.
#[tauri::command]
pub async fn write_layout(open: tauri::State<'_, OpenVault>, layout: String) -> Result<()> {
    let vault = open.turn("writeLayout").await?;
    Ok(vault.write_layout(&layout).await?)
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
    open.ask();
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

pub fn no_vault() -> CommandError {
    CommandError::new("NoVault", "No vault is open")
}

#[cfg(test)]
mod tests {
    use rocky_core::{Error, FolderStorage, NameProblem, Vault, VaultPath};

    use super::{CommandError, on_device, pick_error_code, still_has, still_on};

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
    fn the_systems_programs_get_only_what_the_vault_lists() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Work/.git")).unwrap();
        for file in ["Work/Ideas.typ", "Work/Budget.pdf", "Work/.git/config"] {
            std::fs::write(dir.path().join(file), "").unwrap();
        }
        let vault =
            tauri::async_runtime::block_on(Vault::open(FolderStorage::new(dir.path()).unwrap()))
                .unwrap();
        let at = |path: &str| on_device(&vault, &VaultPath::new(path).unwrap());

        for path in ["Work", "Work/Ideas.typ", "Work/Budget.pdf"] {
            assert_eq!(at(path).unwrap(), dir.path().join(path));
        }
        for path in ["Work/.git/config", ".rocky", "Gone.pdf"] {
            assert_eq!(at(path).unwrap_err().code, "NotFound", "{path}");
        }
        assert!(VaultPath::new("../outside.pdf").is_err());
    }

    #[test]
    fn a_save_made_on_an_older_text_is_refused_with_the_newer_one() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("Ideas.typ"), "\u{feff}one\r\n").unwrap();
        tauri::async_runtime::block_on(async {
            let vault = Vault::open(FolderStorage::new(dir.path()).unwrap())
                .await
                .unwrap();
            let ideas = VaultPath::new("Ideas.typ").unwrap();
            // As it was read, byte order mark aside.
            assert!(still_on(&vault, &ideas, Some("one\r\n")).await.is_ok());
            // Whoever does not say what it was made on writes all the same.
            assert!(still_on(&vault, &ideas, None).await.is_ok());

            std::fs::write(dir.path().join("Ideas.typ"), "two").unwrap();
            let refused = still_on(&vault, &ideas, Some("one\r\n")).await.unwrap_err();
            assert_eq!(
                (refused.code, refused.text.as_deref()),
                ("Changed", Some("two"))
            );

            std::fs::remove_file(dir.path().join("Ideas.typ")).unwrap();
            assert!(still_on(&vault, &ideas, Some("one")).await.is_ok());
        });
    }

    #[test]
    fn a_save_made_on_older_bytes_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("Budget.xlsx"), b"PK\xFF").unwrap();
        tauri::async_runtime::block_on(async {
            let vault = Vault::open(FolderStorage::new(dir.path()).unwrap())
                .await
                .unwrap();
            let budget = VaultPath::new("Budget.xlsx").unwrap();
            assert!(still_has(&vault, &budget, Some(b"PK\xFF")).await.is_ok());
            assert!(still_has(&vault, &budget, None).await.is_ok());
            let refused = still_has(&vault, &budget, Some(b"PK\xFE"))
                .await
                .unwrap_err();
            assert_eq!(refused.code, "Changed");
        });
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
        assert_eq!(
            code(Error::InvalidTemplate {
                template: path.clone(),
                problem: "line 1".into()
            }),
            "InvalidTemplate"
        );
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
