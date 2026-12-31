//! Workspace settings: the vault's own preferences, stored in
//! `.rocky/settings.json` (authoritative user config, not derived).
//!
//! Reading is lenient, so a vault always opens: a missing or unreadable file
//! gives the defaults, and a key whose value is not valid keeps its default.
//! Keys Rocky does not know are kept and written back as they were.
//!
//! To add a setting: add a field to [`Settings`] (camelCase in the file),
//! give it a default in `Default`, and read it in `Deserialize` with
//! `take`. The client mirrors it in `WorkspaceSettings`
//! (`packages/client/src/types.ts`).

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use crate::{DocumentType, Result, VaultPath};

/// Where the workspace settings live in a vault.
pub(crate) const SETTINGS_PATH: &str = ".rocky/settings.json";

pub(crate) fn settings_path() -> Result<VaultPath> {
    VaultPath::new(SETTINGS_PATH)
}

/// The plugin that templates are (ADR-0029).
const TEMPLATES_PLUGIN: &str = "templates";

/// The workspace settings of a vault.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Ignore patterns: globs whose matches stay out of the tree and the
    /// index, beyond `.rocky/` and `.git/` (see the glossary).
    pub ignore: Vec<String>,
    /// What creating or renaming a note does when another note already has
    /// its note name.
    pub note_name_collisions: NameCollisions,
    /// The form a new link's target takes (ADR-0021).
    pub link_target: LinkTargetStyle,
    /// Typing `[[` opens the link picker, as an Obsidian habit (ADR-0021).
    pub double_bracket: bool,
    /// Names of the enabled CSS files in `.rocky/snippets/` (issue #72).
    pub snippets: Vec<String>,
    /// Ids of the plugins enabled in this vault. Built-in Image and Code are on
    /// by default; Typst is built in rather than a plugin (ADR-0029).
    pub enabled_plugins: Vec<String>,
    /// Whether the vault allows third-party plugins from `.rocky/plugins/`
    /// (ADR-0029, Obsidian's restricted mode). Off by default; each plugin is
    /// then still off until it is enabled.
    pub allow_third_party_plugins: bool,
    /// The document type "New note" creates (issue #98). Typst unless the
    /// vault picks another note type; a type whose plugin is off is not
    /// available, and Typst is the default while it is (ADR-0031).
    pub default_note_type: DocumentType,
    /// The syntax the link picker writes in a Markdown note (ADR-0031).
    #[serde(rename = "markdown.links")]
    pub markdown_links: MarkdownLinks,
    /// Whether the file tree lists hidden files.
    pub show_hidden_files: bool,
    /// Whether search, quick open and the link picker offer hidden files. The
    /// file tree has a choice of its own.
    pub include_hidden_in_search: bool,
    /// The folder whose files new ones can be made from, from the vault's root.
    /// None when it is blank.
    #[serde(rename = "templates.folder")]
    pub templates_folder: String,
    /// Keys this version of Rocky does not know, kept as they were.
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

/// The form a new link's target takes (ADR-0021): the shortest target by
/// default, a vault-root path or a path relative to the linking note.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LinkTargetStyle {
    /// The bare note name when it is unique, else the shortest unique path.
    #[default]
    Shortest,
    /// A vault-root path with a leading slash (`/Work/Ideas.typ`).
    VaultRoot,
    /// A path relative to the linking note (`../Work/Ideas.typ`).
    Relative,
}

/// The link syntax the picker writes in a Markdown note (ADR-0031).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MarkdownLinks {
    /// `[[Ideas]]`, as Obsidian writes them by default.
    #[default]
    Wikilink,
    /// `[text](Ideas.md)`, which every Markdown tool reads.
    Markdown,
}

/// How strictly note names must be unique across the vault.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NameCollisions {
    /// Allow the name; the notes sharing it are flagged, since links to
    /// that name are ambiguous.
    #[default]
    Warn,
    /// Refuse the name with [`Error::DuplicateName`](crate::Error).
    Block,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            ignore: Vec::new(),
            note_name_collisions: NameCollisions::Warn,
            link_target: LinkTargetStyle::default(),
            double_bracket: false,
            snippets: Vec::new(),
            enabled_plugins: ["image", "code", "pdf", TEMPLATES_PLUGIN]
                .map(str::to_owned)
                .to_vec(),
            allow_third_party_plugins: false,
            default_note_type: DocumentType::typst(),
            markdown_links: MarkdownLinks::default(),
            show_hidden_files: false,
            include_hidden_in_search: false,
            templates_folder: "Templates".to_owned(),
            other: Map::new(),
        }
    }
}

impl<'de> Deserialize<'de> for Settings {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut map = Map::deserialize(deserializer)?;
        let mut settings = Self::default();
        take(&mut map, "ignore", &mut settings.ignore);
        take(
            &mut map,
            "noteNameCollisions",
            &mut settings.note_name_collisions,
        );
        take(&mut map, "linkTarget", &mut settings.link_target);
        take(&mut map, "doubleBracket", &mut settings.double_bracket);
        take(&mut map, "snippets", &mut settings.snippets);
        take(&mut map, "enabledPlugins", &mut settings.enabled_plugins);
        take(
            &mut map,
            "allowThirdPartyPlugins",
            &mut settings.allow_third_party_plugins,
        );
        take(&mut map, "defaultNoteType", &mut settings.default_note_type);
        take(&mut map, "markdown.links", &mut settings.markdown_links);
        take(&mut map, "showHiddenFiles", &mut settings.show_hidden_files);
        take(
            &mut map,
            "includeHiddenInSearch",
            &mut settings.include_hidden_in_search,
        );
        take(&mut map, "templates.folder", &mut settings.templates_folder);
        settings.other = map;
        Ok(settings)
    }
}

/// Moves `key` out of `map` into `field` when its value is valid for it;
/// an invalid value is dropped and `field` keeps its default.
pub(crate) fn take<T: for<'de> Deserialize<'de>>(
    map: &mut Map<String, Value>,
    key: &str,
    field: &mut T,
) {
    if let Some(value) = map.remove(key)
        && let Ok(value) = serde_json::from_value(value)
    {
        *field = value;
    }
}

impl Settings {
    /// Reads settings from the bytes of `.rocky/settings.json`; anything
    /// unreadable gives the defaults.
    pub(crate) fn from_json(bytes: &[u8]) -> Self {
        serde_json::from_slice(bytes).unwrap_or_default()
    }

    /// The folder of the templates, when the vault has them on.
    pub(crate) fn templates(&self) -> Option<&str> {
        let folder = self.templates_folder.trim().trim_matches('/');
        let is_on = self.enabled_plugins.iter().any(|id| id == TEMPLATES_PLUGIN);
        (is_on && !folder.is_empty()).then_some(folder)
    }

    /// The text of `.rocky/settings.json`: pretty JSON with a final newline.
    pub(crate) fn to_json(&self) -> Vec<u8> {
        let mut bytes = serde_json::to_vec_pretty(self).unwrap_or_default();
        bytes.push(b'\n');
        bytes
    }
}
