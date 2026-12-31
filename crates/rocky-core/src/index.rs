//! The vault index in memory: every folder and file, what each note says about
//! itself, and what each file's content was when it was last looked at. All
//! changes go through [`Index`]'s methods, which keep its parts in step.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::ops::Bound;
use std::sync::{Mutex, OnceLock, PoisonError};

use crate::contain::contained;
use crate::dependencies::resolve_dependency;
use crate::drawing::Drawing;
use crate::folder_settings::{FOLDER_FILE, FolderSettings};
use crate::headings::Heading;
use crate::links::Link;
use crate::markdown::{extract_markdown_headings, extract_markdown_links};
use crate::properties::{IndexedProperty, header_span};
use crate::property_links::{header_links, parent_links};
use crate::source::read_source;
use crate::spreadsheet::{LARGEST_FILE, SheetLinks, TOO_LARGE};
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
    /// The `icon` property: a name, an emoji or characters.
    pub icon: Option<String>,
    /// Every property, in order.
    pub properties: Vec<IndexedProperty>,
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
    /// did not fit in the index's text budget: a search reads it instead,
    /// unless it is too large to be read at all.
    pub text: Option<Box<str>>,
    /// What drawing it is, if one: an Obsidian drawing and the one it was
    /// converted to are told apart by it ([`Vault::one_drawing`]).
    ///
    /// [`Vault::one_drawing`]: crate::Vault
    pub drawing: Option<DrawingKind>,
    /// Why nothing but its properties or its text could be read, to follow the
    /// file's name.
    pub unread: Option<&'static str>,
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
        if text.len() as u64 > LARGEST_FILE {
            return Self::too_large();
        }
        contained(|| Self::parse(path, text, types)).unwrap_or_else(|| Self {
            text: Some(text.into()),
            unread: Some("could not be read, because of a bug in Rocky"),
            ..Self::default()
        })
    }

    /// Whether not even its text is known, nor to be read.
    pub fn is_too_large(&self) -> bool {
        self.unread == Some(TOO_LARGE)
    }

    /// A note with too much in it to read.
    pub fn too_large() -> Self {
        Self {
            unread: Some(TOO_LARGE),
            ..Self::default()
        }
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
        let mut unread = None;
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
            if read.is_none() {
                unread = Some("is nested too deeply");
            }
            let read = read.unwrap_or_default();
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
            icon: properties.icon().map(str::to_owned),
            properties: properties.indexed(),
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
            unread,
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
            icon: properties.icon().map(str::to_owned),
            properties: properties.indexed(),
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
    /// What the settings of each folder say, of those that say anything.
    folders: BTreeMap<VaultPath, FolderSettings>,
    contents: BTreeMap<VaultPath, Content>,
    /// Built on first use after the names in the vault change.
    names: OnceLock<Names>,
    /// What the names that many files share lead to, of those asked for since
    /// the last change: see [`Index::known`].
    led: Mutex<HashMap<String, Option<VaultPath>>>,
    /// The size of the note text kept, and how large it may get.
    text_size: usize,
    text_budget: usize,
    /// The paths changed since [`Index::track_edits`], while a sweep is under
    /// way.
    edited: Option<BTreeSet<VaultPath>>,
    placed: Placed,
}

/// The last paths that something else is at than before: they came, went,
/// became another kind, got another icon or are a folder's settings that say
/// something else. What the tree is made of, besides `parents`.
#[derive(Default)]
struct Placed {
    paths: VecDeque<VaultPath>,
    /// How many were forgotten.
    forgotten: usize,
}

/// How many [`Placed`] paths are remembered: enough for what a program does to
/// the vault between two looks at the tree, and small beside the index.
const PLACED: usize = 50_000;

impl Placed {
    fn add(&mut self, path: &VaultPath) {
        if self.paths.len() == PLACED {
            self.paths.pop_front();
            self.forgotten += 1;
        }
        self.paths.push_back(path.clone());
    }
}

impl Default for Index {
    fn default() -> Self {
        Self {
            entries: BTreeMap::new(),
            file_types: BTreeMap::new(),
            notes: BTreeMap::new(),
            sheets: BTreeMap::new(),
            folders: BTreeMap::new(),
            contents: BTreeMap::new(),
            names: OnceLock::new(),
            led: Mutex::default(),
            text_size: 0,
            text_budget: TEXT_BUDGET,
            edited: None,
            placed: Placed::default(),
        }
    }
}

/// Where each name occurs, so resolving a link does not go through the vault.
/// Names are in lower case: links find a name in another case too. The paths of each are in order.
struct Names {
    /// Paths by their last segment and, for notes, also by their note name.
    paths: HashMap<String, Vec<VaultPath>>,
    aliases: HashMap<String, Vec<VaultPath>>,
    types: DocumentTypes,
}

impl Names {
    fn new(types: &DocumentTypes) -> Self {
        Self {
            paths: HashMap::new(),
            aliases: HashMap::new(),
            types: types.clone(),
        }
    }

    /// Adds the entry at `path`, a `kind`.
    fn add(&mut self, path: &VaultPath, kind: NodeKind) {
        for name in names_of(path, kind, &self.types) {
            add_to(&mut self.paths, name, path);
        }
    }

    fn remove(&mut self, path: &VaultPath, kind: NodeKind) {
        for name in names_of(path, kind, &self.types) {
            remove_from(&mut self.paths, &name, path);
        }
    }

    fn add_aliases(&mut self, path: &VaultPath, aliases: &[String]) {
        for alias in aliases {
            add_to(&mut self.aliases, alias.to_lowercase(), path);
        }
    }

    fn remove_aliases(&mut self, path: &VaultPath, aliases: &[String]) {
        for alias in aliases {
            remove_from(&mut self.aliases, &alias.to_lowercase(), path);
        }
    }
}

/// The names the entry at `path` is found by, besides aliases.
fn names_of(
    path: &VaultPath,
    kind: NodeKind,
    types: &DocumentTypes,
) -> impl Iterator<Item = String> {
    let name = (kind == NodeKind::Note)
        .then(|| types.note_name(path))
        .flatten();
    [Some(path.name()), name]
        .into_iter()
        .flatten()
        .map(str::to_lowercase)
}

/// Adds `path` to those named `name`. Two aliases of a note may differ only in
/// case: it is there once.
fn add_to(names: &mut HashMap<String, Vec<VaultPath>>, name: String, path: &VaultPath) {
    let paths = names.entry(name).or_default();
    // They come in order when all are added.
    if paths.last().is_none_or(|last| last < path) {
        paths.push(path.clone());
    } else if let Err(at) = paths.binary_search(path) {
        paths.insert(at, path.clone());
    }
}

fn remove_from(names: &mut HashMap<String, Vec<VaultPath>>, name: &str, path: &VaultPath) {
    let Some(paths) = names.get_mut(name) else {
        return;
    };
    if let Ok(at) = paths.binary_search(path) {
        paths.remove(at);
    }
    if paths.is_empty() {
        names.remove(name);
    }
}

impl Index {
    /// An index of what is in the vault, before any of it was read: all at once,
    /// which takes far less than one after the other.
    pub fn listed(entries: Vec<(VaultPath, NodeKind, Option<DocumentType>)>) -> Self {
        let mut entries = entries;
        entries.sort_unstable_by(|(one, ..), (other, ..)| one.cmp(other));
        let mut index = Self::default();
        let files = || {
            let files = entries.iter();
            files.filter(|(_, kind, _)| *kind != NodeKind::Folder)
        };
        index.contents = files()
            .map(|(path, ..)| (path.clone(), Content::default()))
            .collect();
        index.notes = files()
            .filter(|(_, kind, _)| *kind == NodeKind::Note)
            .map(|(path, ..)| (path.clone(), NoteIndex::default()))
            .collect();
        index.file_types = files()
            .map(|(path, _, document_type)| (path.clone(), document_type.clone()))
            .collect();
        index.entries = entries
            .into_iter()
            .map(|(path, kind, _)| (path, kind))
            .collect();
        index
    }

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

    /// What is directly in `folder`, in order. What is deeper is stepped over.
    pub fn children(&self, folder: &VaultPath) -> Vec<(&VaultPath, NodeKind)> {
        let prefix = match folder.is_root() {
            true => String::new(),
            false => format!("{folder}/"),
        };
        let from = |start: &str| {
            self.entries
                .range::<str, _>((Bound::Included(start), Bound::Unbounded))
        };
        let mut children = Vec::new();
        let mut entries = from(&prefix);
        while let Some((path, kind)) = entries.next() {
            let Some(rest) = path.as_str().strip_prefix(&prefix) else {
                break;
            };
            match rest.split_once('/') {
                None => children.push((path, *kind)),
                // `0` is what comes after `/`.
                Some((inner, _)) => entries = from(&format!("{prefix}{inner}0")),
            }
        }
        children
    }

    /// Names what is where now, for [`Index::placed_since`].
    pub fn place_count(&self) -> usize {
        self.placed.forgotten + self.placed.paths.len()
    }

    /// The paths that something else is at than when `count` was the
    /// [`Index::place_count`]; `None` when that is not known any more.
    pub fn placed_since(&self, count: usize) -> Option<BTreeSet<&VaultPath>> {
        let skipped = count.checked_sub(self.placed.forgotten)?;
        (skipped <= self.placed.paths.len())
            .then(|| self.placed.paths.iter().skip(skipped).collect())
    }

    /// Has `path` be one of [`Index::placed_since`], for what is shown there
    /// besides the entry itself.
    pub fn touch(&mut self, path: &VaultPath) {
        self.placed.add(path);
    }

    /// Forgets what came while the vault was opened: nobody asks for the
    /// changes since then.
    pub fn forget_placed(&mut self) {
        self.placed.forgotten += self.placed.paths.len();
        self.placed.paths = VecDeque::new();
    }

    /// The entry at `path` came, went (`was` is then what it was) or changed.
    fn place(&mut self, path: &VaultPath, was: Option<NodeKind>, is: Option<NodeKind>) {
        if was == is {
            return;
        }
        self.placed.add(path);
        self.forget_known();
        if let Some(names) = self.names.get_mut() {
            if let Some(kind) = was {
                names.remove(path, kind);
            }
            if let Some(kind) = is {
                names.add(path, kind);
            }
        }
    }

    /// The aliases of the note at `path` are about to change from those it has
    /// to `aliases`.
    fn set_aliases(&mut self, path: &VaultPath, aliases: &[String]) {
        let known = self.notes.get(path).map_or(&[][..], |note| &note.aliases);
        if known == aliases {
            return;
        }
        if let Some(names) = self.names.get_mut() {
            names.remove_aliases(path, known);
            names.add_aliases(path, aliases);
        }
        self.forget_known();
    }

    /// Lets go of what is only quicker to keep up to date when few things
    /// change; it is built again when it is asked for.
    pub fn many_changes(&mut self) {
        self.names.take();
        self.forget_known();
    }

    /// What `target` leads to, which `find` tells and is remembered until a
    /// name changes. A vault of code projects has thousands of files with one
    /// name and a link to it in each, and looking through the first for each of
    /// the second takes minutes.
    pub fn known(
        &self,
        target: String,
        find: impl FnOnce() -> Option<VaultPath>,
    ) -> Option<VaultPath> {
        let known = || self.led.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(path) = known().get(&target) {
            return path.clone();
        }
        let path = find();
        known().insert(target, path.clone());
        path
    }

    fn forget_known(&mut self) {
        let known = self.led.get_mut();
        known.unwrap_or_else(PoisonError::into_inner).clear();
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

    pub fn folders(&self) -> &BTreeMap<VaultPath, FolderSettings> {
        &self.folders
    }

    /// Whether the folder of the note at `path`, or the one around that, chose a
    /// name that the tree shows for something in it, or any folder one for a
    /// clone of the note.
    fn is_shown_as(&self, path: &VaultPath) -> bool {
        let folder = path.parent();
        let around = folder.as_ref().and_then(VaultPath::parent);
        self.folders.iter().any(|(at, settings)| {
            let near = Some(at) == folder.as_ref() || Some(at) == around.as_ref();
            let mut items = settings.items.iter().filter(|item| item.is_shown_as());
            items.any(|item| match item.clone_of() {
                None => near,
                Some(target) => target == *path || Some(&target) == folder.as_ref(),
            })
        })
    }

    /// Records what the settings at `path`, a folder's file, say.
    pub fn set_folder(&mut self, path: &VaultPath, settings: FolderSettings) {
        let Some(folder) = path.parent() else {
            return;
        };
        let new = (settings != FolderSettings::default()).then_some(settings);
        let old = match new.clone() {
            Some(settings) => self.folders.insert(folder, settings),
            None => self.folders.remove(&folder),
        };
        if old != new {
            self.touch(path);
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
            self.place(&path, None, Some(NodeKind::Folder));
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
        self.place(&path, self.kind(&path), Some(kind));
        // Of two files that are one drawing, a link leads to one.
        let drawing = |note: Option<&NoteIndex>| note.and_then(|note| note.drawing);
        if drawing(note.as_ref()) != drawing(self.notes.get(&path)) {
            self.forget_known();
        }
        let icon = |note: Option<&NoteIndex>| note.and_then(|note| note.icon.clone());
        if icon(note.as_ref()) != icon(self.notes.get(&path)) {
            self.touch(&path);
        }
        // The tree may show it by a name that it has or had.
        let known = self.notes.get(&path);
        let names = |note: &NoteIndex| (note.title.clone(), note.aliases.clone());
        if note.as_ref().map(names) != known.map(names) && self.is_shown_as(&path) {
            self.touch(&path);
        }
        self.set_aliases(
            &path,
            note.as_ref().map_or(&[], |note| note.aliases.as_slice()),
        );
        self.entries.insert(path.clone(), kind);
        self.file_types.insert(path.clone(), document_type);
        self.contents.insert(path.clone(), content);
        self.sheets.remove(&path);
        match note {
            Some(note) => self.notes.insert(path, note),
            None => self.notes.remove(&path),
        };
    }

    /// Notes storage's version of the file at `path`, of which nothing is known
    /// but that it is there; false when that is not so. This is no edit.
    pub fn set_first_version(&mut self, path: &VaultPath, version: Option<FileVersion>) -> bool {
        match self.contents.get_mut(path) {
            Some(Content {
                hash: None,
                version: known @ None,
            }) => {
                *known = version;
                true
            }
            _ => false,
        }
    }

    pub fn set_content(&mut self, path: VaultPath, content: Content) {
        self.note_edit(&path);
        self.contents.insert(path, content);
    }

    /// Drops the one entry at `path`.
    pub fn remove(&mut self, path: &VaultPath) {
        self.note_edit(path);
        self.set_aliases(path, &[]);
        let was = self.entries.remove(path);
        self.place(path, was, None);
        self.file_types.remove(path);
        if let Some(note) = self.notes.remove(path) {
            self.text_size -= note.text_size();
        }
        self.contents.remove(path);
        self.sheets.remove(path);
        if path.name() == FOLDER_FILE {
            self.set_folder(path, FolderSettings::default());
        }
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
        self.place(from, Some(kind), None);
        self.place(&to, self.kind(&to), Some(kind));
        if let Some(document_type) = self.file_types.remove(from) {
            self.file_types.insert(to.clone(), document_type);
        }
        if let Some(note) = self.notes.get(from) {
            let aliases = note.aliases.clone();
            self.set_aliases(from, &[]);
            self.set_aliases(&to, &aliases);
        }
        if let Some(note) = self.notes.remove(from) {
            self.notes.insert(to.clone(), note);
        }
        if let Some(sheet) = self.sheets.remove(from) {
            self.sheets.insert(to.clone(), sheet);
        }
        if from.name() == FOLDER_FILE
            && let Some(settings) = from.parent().and_then(|at| self.folders.remove(&at))
            && to.name() == FOLDER_FILE
        {
            self.set_folder(&to, settings);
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
            // Which note is the folder's tells where a parent is.
            folders: self
                .folders
                .iter()
                .filter_map(|(folder, settings)| {
                    let note = map(&folder.join(settings.index.as_ref()?).ok()?);
                    let folder = map(folder);
                    let index =
                        (note.parent().as_ref() == Some(&folder)).then(|| note.name().to_owned());
                    let settings = FolderSettings {
                        index,
                        ..FolderSettings::default()
                    };
                    Some((folder, settings))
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
            let mut names = Names::new(types);
            for (path, kind) in &self.entries {
                names.add(path, *kind);
            }
            for (path, note) in &self.notes {
                names.add_aliases(path, &note.aliases);
            }
            names
        })
    }
}
