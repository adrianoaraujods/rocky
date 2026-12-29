//! The vault index in memory: every folder and file, what each note says about
//! itself, and what each file's content was when it was last looked at. All
//! changes go through [`Index`]'s methods, which keep its parts in step.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::OnceLock;

use crate::dependencies::resolve_dependency;
use crate::drawing::Drawing;
use crate::headings::Heading;
use crate::links::Link;
use crate::markdown::{extract_markdown_headings, extract_markdown_links};
use crate::properties::header_span;
use crate::property_links::{header_links, parent_links};
use crate::source::read_source;
use crate::spreadsheet::SheetLinks;
use crate::storage::FileVersion;
use crate::tree::NodeKind;
use crate::{DocumentType, DocumentTypes, HeaderFormat, NoteHeader, VaultPath};

/// What the index keeps of a note's text, so that following links, backlinks
/// and quick open never read the note again.
#[derive(Debug, Clone, Default)]
pub(crate) struct NoteIndex {
    /// The `title` property.
    pub title: Option<String>,
    /// The `aliases` property: names links resolve to besides the note name.
    pub aliases: Vec<String>,
    /// The `parents` targets. They resolve against the current index
    /// whenever the tree is built, so moves and newly-created parents cannot
    /// leave a resolved clone edge stale (issue #69).
    pub parents: Vec<Link>,
    /// What a link's `#heading` fragment is matched against (issue #63).
    pub headings: Vec<Heading>,
    /// The files it imports, includes or reads (`image()`, `csv()`…), resolved
    /// against the vault, sorted (ADR-0024, issue #68).
    pub dependencies: Vec<VaultPath>,
    /// Its links into the vault, in source order.
    pub links: Vec<Link>,
    /// The files a Typst note names by path, as written. They follow a rename
    /// or move.
    pub paths: Vec<Link>,
    /// The note's whole text, for full-text search; of a drawing, the text
    /// drawn in it and its properties. `None` for a note that
    /// did not fit in the index's text budget: a search reads it instead.
    pub text: Option<Box<str>>,
    /// What drawing it is, if one: an Obsidian drawing and the one it was
    /// converted to are told apart by it ([`Vault::one_drawing`]).
    ///
    /// [`Vault::one_drawing`]: crate::Vault
    pub drawing: Option<DrawingKind>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DrawingKind {
    /// A Markdown note that Obsidian's Excalidraw plugin wrote (ADR-0036).
    Obsidian,
    /// An `.excalidraw` file with a drawing in it that can be read.
    Excalidraw,
}

impl NoteIndex {
    /// Reads `text`, the note at `path`, parsing it once.
    ///
    /// A vault holds files from anywhere. One that a bug keeps from being
    /// parsed is still found by its name and its text, and leaves the rest of
    /// the vault alone, where panics unwind: everywhere but on wasm32.
    pub fn read(path: &VaultPath, text: &str, types: &DocumentTypes) -> Self {
        contained(|| Self::parse(path, text, types)).unwrap_or_else(|| {
            eprintln!(
                "rocky: \"{path}\" could not be parsed; its links and properties are left out"
            );
            Self {
                text: Some(text.into()),
                ..Self::default()
            }
        })
    }

    fn parse(path: &VaultPath, text: &str, types: &DocumentTypes) -> Self {
        let format = types
            .document_type(path)
            .map_or(HeaderFormat::Typst, HeaderFormat::of);
        if format == HeaderFormat::Drawing {
            return Self::read_drawing(text);
        }
        let markdown = format == HeaderFormat::Markdown;
        let header = NoteHeader::parse_as(text, format);
        let properties = header.properties();
        let owned = |texts: Vec<&str>| texts.into_iter().map(str::to_owned).collect();
        let (headings, links, paths, dependencies) = if markdown {
            // Markdown has no imports: its notes never have dependencies
            // (ADR-0031).
            (
                extract_markdown_headings(text),
                extract_markdown_links(text),
                Vec::new(),
                Vec::new(),
            )
        } else {
            let read = read_source(text);
            let mut dependencies: Vec<VaultPath> = read
                .dependencies
                .iter()
                .filter_map(|dependency| resolve_dependency(path, dependency))
                .collect();
            dependencies.sort();
            dependencies.dedup();
            let mut links = header_links(text, format);
            links.extend(read.links);
            (read.headings, links, read.paths, dependencies)
        };
        Self {
            title: properties.title().map(str::to_owned),
            aliases: owned(properties.aliases()),
            parents: header_span(text, format)
                .map(|span| parent_links(text, span.yaml, properties))
                .unwrap_or_default(),
            headings,
            dependencies,
            links,
            paths,
            text: Some(text.into()),
            drawing: (markdown && properties.get("excalidraw-plugin").is_some())
                .then_some(DrawingKind::Obsidian),
        }
    }

    /// Reads `text`, a drawing. One that cannot be read says nothing.
    fn read_drawing(text: &str) -> Self {
        let Ok(Some(drawing)) = Drawing::parse(text) else {
            return Self {
                text: Some("".into()),
                ..Self::default()
            };
        };
        let header = NoteHeader::of_drawing(text, &drawing);
        let properties = header.properties();
        let aliases = properties.aliases();
        Self {
            title: properties.title().map(str::to_owned),
            aliases: aliases.into_iter().map(str::to_owned).collect(),
            parents: drawing
                .header()
                .map(|span| parent_links(text, span.yaml, properties))
                .unwrap_or_default(),
            links: drawing.links(),
            text: Some(drawing.searched_text().into()),
            drawing: Some(DrawingKind::Excalidraw),
            ..Self::default()
        }
    }

    /// Everything in it that follows a rename or move: its links, the
    /// files it names by path and its `parents`.
    pub fn targets(&self) -> impl Iterator<Item = &Link> {
        self.links.iter().chain(&self.paths).chain(&self.parents)
    }

    /// The bytes of text it holds.
    pub fn text_size(&self) -> usize {
        self.text.as_ref().map_or(0, |text| text.len())
    }
}

/// What `read` gives, or `None` when it panics, which the panic hook reports.
fn contained<T>(read: impl FnOnce() -> T) -> Option<T> {
    // What it was reading is dropped with it, so nothing is left half done.
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(read)).ok()
}

/// How much note text the index keeps for search. A vault of 7,500 notes has
/// about 17 MB, so all but the largest fit whole, and the app stays within what
/// a phone can spare however large the vault.
const TEXT_BUDGET: usize = 64 * 1024 * 1024;

/// What a file held when it was last looked at.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Content {
    /// The hash of its bytes. Always there for a note and for a spreadsheet;
    /// another file is only read, and hashed, when something needs its hash.
    pub hash: Option<u64>,
    /// Storage's version of the file those bytes came from. `None` when the
    /// storage has none, and after Rocky wrote or moved the file itself.
    pub version: Option<FileVersion>,
}

pub(crate) struct Index {
    /// Every indexed folder, note and file (not the root).
    entries: BTreeMap<VaultPath, NodeKind>,
    /// Every indexed file's document type: Typst for Typst notes, another
    /// registered type for other notes, and `None` for a file without one.
    file_types: BTreeMap<VaultPath, Option<DocumentType>>,
    notes: BTreeMap<VaultPath, NoteIndex>,
    /// The links in spreadsheets, of those that have any or cannot be read.
    sheets: BTreeMap<VaultPath, SheetLinks>,
    contents: BTreeMap<VaultPath, Content>,
    /// Built on first use after the names in the vault change.
    names: OnceLock<Names>,
    /// The size of the note text kept, and how large it may get.
    text_size: usize,
    text_budget: usize,
    /// The paths changed since [`Index::track_edits`], while a sweep is under
    /// way.
    edited: Option<BTreeSet<VaultPath>>,
}

impl Default for Index {
    fn default() -> Self {
        Self {
            entries: BTreeMap::new(),
            file_types: BTreeMap::new(),
            notes: BTreeMap::new(),
            sheets: BTreeMap::new(),
            contents: BTreeMap::new(),
            names: OnceLock::new(),
            text_size: 0,
            text_budget: TEXT_BUDGET,
            edited: None,
        }
    }
}

/// Where each name occurs, so resolving a link does not go through the vault.
/// Names are in lower case: links find a name in another case too.
#[derive(Default)]
struct Names {
    /// Paths by their last segment and, for notes, also by their note name.
    paths: HashMap<String, Vec<VaultPath>>,
    aliases: HashMap<String, Vec<VaultPath>>,
}

impl Index {
    /// An index without anything in it, which keeps as much text as this one.
    pub fn emptied(&self) -> Self {
        Self {
            text_budget: self.text_budget,
            ..Self::default()
        }
    }

    pub fn entries(&self) -> &BTreeMap<VaultPath, NodeKind> {
        &self.entries
    }

    pub fn kind(&self, path: &VaultPath) -> Option<NodeKind> {
        self.entries.get(path).copied()
    }

    pub fn file_types(&self) -> &BTreeMap<VaultPath, Option<DocumentType>> {
        &self.file_types
    }

    pub fn notes(&self) -> &BTreeMap<VaultPath, NoteIndex> {
        &self.notes
    }

    pub fn sheets(&self) -> &BTreeMap<VaultPath, SheetLinks> {
        &self.sheets
    }

    /// Records the links in the spreadsheet at `path`, once the file is.
    pub fn set_sheet(&mut self, path: VaultPath, sheet: SheetLinks) {
        if sheet == SheetLinks::default() {
            self.sheets.remove(&path);
        } else {
            self.sheets.insert(path, sheet);
        }
    }

    pub fn content(&self, path: &VaultPath) -> Content {
        self.contents.get(path).copied().unwrap_or_default()
    }

    pub fn hash(&self, path: &VaultPath) -> Option<u64> {
        self.contents.get(path)?.hash
    }

    /// Records the folder Rocky just made at `path`. The index may still list
    /// one there that was deleted outside Rocky.
    pub fn make_folder(&mut self, path: VaultPath) {
        self.remove(&path);
        self.insert_folder(path);
    }

    /// Whether `bytes` more note text would still be kept.
    pub fn has_room_for_text(&self, bytes: usize) -> bool {
        self.text_size + bytes <= self.text_budget
    }

    /// Drops the text kept of the note at `path`, before it is replaced.
    pub fn drop_text(&mut self, path: &VaultPath) {
        if let Some(note) = self.notes.get_mut(path) {
            self.text_size -= note.text_size();
            note.text = None;
        }
    }

    /// Whether the text of the note at `path`, of `size` bytes, is not kept
    /// though it would fit by now.
    pub fn could_keep_text(&self, path: &VaultPath, size: u64) -> bool {
        self.notes.get(path).is_some_and(|note| note.text.is_none())
            && usize::try_from(size).is_ok_and(|size| self.has_room_for_text(size))
    }

    /// Keeps at most `bytes` of note text from now on, starting with none.
    pub fn set_text_budget(&mut self, bytes: usize) {
        for note in self.notes.values_mut() {
            note.text = None;
        }
        self.text_size = 0;
        self.text_budget = bytes;
    }

    /// Starts noting which paths change, for [`Index::take_edits`].
    pub fn track_edits(&mut self) {
        self.edited = Some(BTreeSet::new());
    }

    /// The paths that changed since [`Index::track_edits`], which are no
    /// longer noted.
    pub fn take_edits(&mut self) -> BTreeSet<VaultPath> {
        self.edited.take().unwrap_or_default()
    }

    fn note_edit(&mut self, path: &VaultPath) {
        if let Some(edited) = &mut self.edited {
            edited.insert(path.clone());
        }
    }

    pub fn insert_folder(&mut self, path: VaultPath) {
        if self.kind(&path) != Some(NodeKind::Folder) {
            self.remove(&path);
            self.entries.insert(path, NodeKind::Folder);
        }
    }

    /// Records the file at `path`, replacing what was known of it. `note` is
    /// what it says about itself, when it is a note.
    pub fn insert_file(
        &mut self,
        path: VaultPath,
        document_type: Option<DocumentType>,
        content: Content,
        mut note: Option<NoteIndex>,
    ) {
        self.note_edit(&path);
        self.text_size -= self.notes.get(&path).map_or(0, NoteIndex::text_size);
        if let Some(note) = &mut note {
            if !self.has_room_for_text(note.text_size()) {
                note.text = None;
            }
            self.text_size += note.text_size();
        }
        let kind = match note {
            Some(_) => NodeKind::Note,
            None => NodeKind::File,
        };
        // Saving a note leaves the names alone unless its aliases change.
        let same_names = self.kind(&path) == Some(kind)
            && self.notes.get(&path).map(|note| &note.aliases)
                == note.as_ref().map(|note| &note.aliases);
        if !same_names {
            self.names.take();
        }
        self.entries.insert(path.clone(), kind);
        self.file_types.insert(path.clone(), document_type);
        self.contents.insert(path.clone(), content);
        self.sheets.remove(&path);
        match note {
            Some(note) => self.notes.insert(path, note),
            None => self.notes.remove(&path),
        };
    }

    pub fn set_content(&mut self, path: VaultPath, content: Content) {
        self.note_edit(&path);
        self.contents.insert(path, content);
    }

    /// Drops the one entry at `path`.
    pub fn remove(&mut self, path: &VaultPath) {
        self.note_edit(path);
        if self.entries.remove(path).is_some() {
            self.names.take();
        }
        self.file_types.remove(path);
        if let Some(note) = self.notes.remove(path) {
            self.text_size -= note.text_size();
        }
        self.contents.remove(path);
        self.sheets.remove(path);
    }

    /// `path` and everything inside it, in order.
    pub fn inside(&self, path: &VaultPath) -> Vec<VaultPath> {
        self.entries
            .range(path.clone()..)
            .map(|(entry, _)| entry)
            .take_while(|entry| entry.as_str().starts_with(path.as_str()))
            .filter(|entry| entry.starts_with(path))
            .cloned()
            .collect()
    }

    /// Records that the entry at `from` is now at `to`. Its content is the
    /// same, but storage's version of the file may not be.
    pub fn rename(&mut self, from: &VaultPath, to: VaultPath) {
        let Some(kind) = self.entries.remove(from) else {
            return;
        };
        self.note_edit(from);
        self.note_edit(&to);
        self.names.take();
        if let Some(document_type) = self.file_types.remove(from) {
            self.file_types.insert(to.clone(), document_type);
        }
        if let Some(note) = self.notes.remove(from) {
            self.notes.insert(to.clone(), note);
        }
        if let Some(sheet) = self.sheets.remove(from) {
            self.sheets.insert(to.clone(), sheet);
        }
        if let Some(Content { hash, .. }) = self.contents.remove(from) {
            self.contents.insert(
                to.clone(),
                Content {
                    hash,
                    version: None,
                },
            );
        }
        self.entries.insert(to, kind);
    }

    /// Replaces what the note at `path` depends on.
    pub fn set_dependencies(&mut self, path: &VaultPath, dependencies: Vec<VaultPath>) {
        if let Some(note) = self.notes.get_mut(path) {
            note.dependencies = dependencies;
        }
    }

    /// A copy with every path passed through `map`, for link resolution only:
    /// it leaves out what resolving a link does not look at.
    pub fn mapped(&self, map: impl Fn(&VaultPath) -> VaultPath) -> Self {
        Self {
            entries: self
                .entries
                .iter()
                .map(|(path, kind)| (map(path), *kind))
                .collect(),
            notes: self
                .notes
                .iter()
                .filter(|(_, note)| !note.aliases.is_empty() || note.drawing.is_some())
                .map(|(path, note)| {
                    let aliases = note.aliases.clone();
                    (
                        map(path),
                        NoteIndex {
                            aliases,
                            drawing: note.drawing,
                            ..NoteIndex::default()
                        },
                    )
                })
                .collect(),
            ..Self::default()
        }
    }

    /// The entries whose last segment is `name`, or whose note name is, in any
    /// case.
    pub fn named(&self, name: &str, types: &DocumentTypes) -> &[VaultPath] {
        self.names(types)
            .paths
            .get(&name.to_lowercase())
            .map_or(&[], Vec::as_slice)
    }

    /// The notes with `alias` among their aliases, in any case.
    pub fn with_alias(&self, alias: &str, types: &DocumentTypes) -> &[VaultPath] {
        self.names(types)
            .aliases
            .get(&alias.to_lowercase())
            .map_or(&[], Vec::as_slice)
    }

    fn names(&self, types: &DocumentTypes) -> &Names {
        self.names.get_or_init(|| {
            let mut names = Names::default();
            for (path, kind) in &self.entries {
                let mut add = |name: &str| {
                    names
                        .paths
                        .entry(name.to_lowercase())
                        .or_default()
                        .push(path.clone());
                };
                add(path.name());
                if *kind == NodeKind::Note
                    && let Some(name) = types.note_name(path)
                {
                    add(name);
                }
            }
            for (path, note) in &self.notes {
                for alias in &note.aliases {
                    let notes = names.aliases.entry(alias.to_lowercase()).or_default();
                    // Two of its aliases may differ only in case.
                    if notes.last() != Some(path) {
                        notes.push(path.clone());
                    }
                }
            }
            names
        })
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::contained;

    #[test]
    fn a_panic_in_reading_one_file_is_contained() {
        assert_eq!(contained(|| 1), Some(1));
        assert_eq!(contained(|| -> u8 { panic!("a bug in a parser") }), None);
    }
}
