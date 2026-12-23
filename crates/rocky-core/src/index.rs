//! The vault index in memory: every folder and file, what each note says about
//! itself, and what each file's content was when it was last looked at. All
//! changes go through [`Index`]'s methods, which keep its parts in step.

use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

use crate::dependencies::resolve_dependency;
use crate::headings::Heading;
use crate::links::Link;
use crate::markdown::{extract_markdown_headings, extract_markdown_links};
use crate::properties::header_span;
use crate::property_links::parent_links;
use crate::source::read_source;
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
    /// The files its `#import`, `#include` and `image()` calls point at,
    /// resolved against the vault, sorted (ADR-0024, issue #68).
    pub dependencies: Vec<VaultPath>,
    /// Its links into the vault, in source order.
    pub links: Vec<Link>,
}

impl NoteIndex {
    /// Reads `text`, the note at `path`, parsing it once.
    pub fn read(path: &VaultPath, text: &str, types: &DocumentTypes) -> Self {
        let markdown = types.document_type(path) == Some(&DocumentType::markdown());
        let format = if markdown {
            HeaderFormat::Markdown
        } else {
            HeaderFormat::Typst
        };
        let header = NoteHeader::parse_as(text, format);
        let properties = header.properties();
        let owned = |texts: Vec<&str>| texts.into_iter().map(str::to_owned).collect();
        let (headings, links, dependencies) = if markdown {
            // Markdown has no imports: its notes never have dependencies
            // (ADR-0031).
            (
                extract_markdown_headings(text),
                extract_markdown_links(text),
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
            (read.headings, read.links, dependencies)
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
        }
    }

    /// Everything in it that follows a rename or move: its links and its
    /// `parents`.
    pub fn targets(&self) -> impl Iterator<Item = &Link> {
        self.links.iter().chain(&self.parents)
    }
}

/// What a file held when it was last looked at.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Content {
    /// The hash of its bytes. Always there for a note; a file that is not a
    /// note is only read, and hashed, when something needs its hash.
    pub hash: Option<u64>,
    /// Storage's version of the file those bytes came from. `None` when the
    /// storage has none, and after Rocky wrote or moved the file itself.
    pub version: Option<FileVersion>,
}

#[derive(Default)]
pub(crate) struct Index {
    /// Every indexed folder, note and file (not the root).
    entries: BTreeMap<VaultPath, NodeKind>,
    /// Every indexed file's document type: Typst for Typst notes, another
    /// registered type for other notes, and `None` for a file without one.
    file_types: BTreeMap<VaultPath, Option<DocumentType>>,
    notes: BTreeMap<VaultPath, NoteIndex>,
    contents: BTreeMap<VaultPath, Content>,
    /// Built on first use after the names in the vault change.
    names: OnceLock<Names>,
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

    pub fn content(&self, path: &VaultPath) -> Content {
        self.contents.get(path).copied().unwrap_or_default()
    }

    pub fn hash(&self, path: &VaultPath) -> Option<u64> {
        self.contents.get(path)?.hash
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
        note: Option<NoteIndex>,
    ) {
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
        match note {
            Some(note) => self.notes.insert(path, note),
            None => self.notes.remove(&path),
        };
    }

    pub fn set_content(&mut self, path: VaultPath, content: Content) {
        self.contents.insert(path, content);
    }

    /// Drops the one entry at `path`.
    pub fn remove(&mut self, path: &VaultPath) {
        if self.entries.remove(path).is_some() {
            self.names.take();
        }
        self.file_types.remove(path);
        self.notes.remove(path);
        self.contents.remove(path);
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
        self.names.take();
        if let Some(document_type) = self.file_types.remove(from) {
            self.file_types.insert(to.clone(), document_type);
        }
        if let Some(note) = self.notes.remove(from) {
            self.notes.insert(to.clone(), note);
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
                .filter(|(_, note)| !note.aliases.is_empty())
                .map(|(path, note)| {
                    let aliases = note.aliases.clone();
                    (
                        map(path),
                        NoteIndex {
                            aliases,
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
