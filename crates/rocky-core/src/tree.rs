use std::collections::{BTreeMap, HashMap, HashSet};

use serde::ser::SerializeStruct as _;
use serde::{Serialize, Serializer};

use crate::folder_items::{FolderItem, TreeExtra, by_name, clone_name};
use crate::folder_settings::FolderSettings;
use crate::index::NoteIndex;
use crate::{DocumentTypes, NameProblem, VaultPath};

/// One node of the vault's tree: a folder, a note or another file.
///
/// Serialized without what the page can tell by itself, as a large vault has
/// 100,000 of them: the `path` of one that is where its name says, in what lists
/// it; the `kind` of a file; and `children` when there are none.
/// `packages/client/src/tree.ts` puts these back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeNode {
    /// The file or folder name (with its extension); empty for the root.
    pub name: String,
    pub path: VaultPath,
    pub kind: NodeKind,
    /// Whether this is an extra position, from the settings of the folder that
    /// lists it (ADR-0043) or from the note's `parents` property (issue #69),
    /// rather than its home on disk. A folder's says nothing of what is in it:
    /// that is told of once, at its home.
    pub clone: bool,
    /// The folder or note this clone position sits under. Absent at home.
    pub clone_parent: Option<VaultPath>,
    /// What is wrong with the name of a note or folder that breaks the
    /// note-name rules (a file made outside Rocky), so it can be flagged.
    /// Serialized as the explanation.
    pub name_problem: Option<NameProblem>,
    /// What to show instead of a folder's name, from its settings (ADR-0043).
    pub title: Option<String>,
    /// Whether a folder starts open, from its settings.
    pub open: bool,
    /// A folder's folder note (ADR-0022): the note inside it that its settings
    /// name, or else the one that shares its name, `Projects/Projects.typ`,
    /// opened when the folder is opened. It is not listed among the folder's
    /// children.
    pub folder_note: Option<VaultPath>,
    /// Whether that is so by the folder's settings: it is then renamed and moved
    /// without the folder, and the folder without it.
    pub folder_note_chosen: bool,
    /// A note's `icon` property, when it is text, or a folder's own icon, from
    /// its settings. How it is shown is up to the page (`note-icon.ts` in
    /// `@rocky/app`).
    pub icon: Option<String>,
    /// The `icon` property of a folder's folder note.
    pub folder_note_icon: Option<String>,
    /// Other notes with this note's note name (ignoring case), so links to
    /// that name are ambiguous: the first [`SAME_NAME_SHOWN`] of them. Empty
    /// for folders, files and notes whose name is unique.
    pub same_name: Vec<VaultPath>,
    /// Whether there are more clones under this note than it lists: some would
    /// be a clone of a clone too many times over.
    pub cut_short: bool,
    /// The name to show instead of its own, one of a note's title and aliases,
    /// from the settings of the folder it is in.
    pub show_as: Option<String>,
    /// Whether what is in this folder is to be listed in its place, from the
    /// settings of the folder it is in.
    pub inline: bool,
    /// The separators and links of a folder, in order.
    pub extras: Vec<TreeExtra>,
    /// In the order of the folder's settings, and after that what those do not
    /// name: folders first, then files, each by name ignoring case. Empty for
    /// files. Notes have the clone children whose `parents` name them.
    pub children: Vec<TreeNode>,
}

impl Serialize for TreeNode {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        Listed(self, None).serialize(serializer)
    }
}

/// A node, and the path of the one that lists it.
struct Listed<'a>(&'a TreeNode, Option<&'a VaultPath>);

impl Serialize for Listed<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let Self(node, lister) = self;
        let mut map = serializer.serialize_struct("TreeNode", 18)?;
        map.serialize_field("name", &node.name)?;
        if !lister.is_some_and(|lister| node.is_in(lister)) {
            map.serialize_field("path", &node.path)?;
        }
        if node.kind != NodeKind::File {
            map.serialize_field("kind", &node.kind)?;
        }
        if node.clone {
            map.serialize_field("clone", &true)?;
        }
        if let Some(parent) = &node.clone_parent {
            map.serialize_field("cloneParent", parent)?;
        }
        if let Some(problem) = &node.name_problem {
            map.serialize_field("nameProblem", &problem.to_string())?;
        }
        if let Some(title) = &node.title {
            map.serialize_field("title", title)?;
        }
        if node.open {
            map.serialize_field("open", &true)?;
        }
        if let Some(note) = &node.folder_note {
            map.serialize_field("folderNote", note)?;
        }
        if node.folder_note_chosen {
            map.serialize_field("folderNoteChosen", &true)?;
        }
        if let Some(icon) = &node.icon {
            map.serialize_field("icon", icon)?;
        }
        if let Some(icon) = &node.folder_note_icon {
            map.serialize_field("folderNoteIcon", icon)?;
        }
        if !node.same_name.is_empty() {
            map.serialize_field("sameName", &node.same_name)?;
        }
        if node.cut_short {
            map.serialize_field("cutShort", &true)?;
        }
        if let Some(name) = &node.show_as {
            map.serialize_field("showAs", name)?;
        }
        if node.inline {
            map.serialize_field("inline", &true)?;
        }
        if !node.extras.is_empty() {
            map.serialize_field("extras", &node.extras)?;
        }
        if !node.children.is_empty() {
            let children = node.children.iter();
            let children: Vec<Listed<'_>> = children
                .map(|child| Listed(child, Some(&node.path)))
                .collect();
            map.serialize_field("children", &children)?;
        }
        map.end()
    }
}

impl TreeNode {
    /// Whether its path is its name in the folder at `folder`.
    fn is_in(&self, folder: &VaultPath) -> bool {
        let rest = match folder.is_root() {
            true => Some(self.path.as_str()),
            false => (self.path.as_str().strip_prefix(folder.as_str()))
                .and_then(|rest| rest.strip_prefix('/')),
        };
        rest == Some(self.name.as_str())
    }
}

/// How many of the notes sharing a name each of them lists. A vault with a
/// `README` in every folder would otherwise list them all in every one.
pub(crate) const SAME_NAME_SHOWN: usize = 10;

/// How deep clones are listed under each other, and how many under the notes of
/// one folder in all. Each note is listed with its own clones wherever it is
/// one, so 12 notes that name each other would be a hundred million.
const CLONES_DEEP: usize = 32;
const CLONES_SHOWN: usize = 20_000;

/// Where a list of clones is, and how many may still be listed.
struct Clones {
    /// The notes that it is under, at any depth.
    lineage: Vec<VaultPath>,
    room: usize,
}

/// The index's classification of a tree node (the glossary's Kind, plus
/// folders).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Folder,
    /// Any file whose document type is a note type.
    Note,
    /// Every other file.
    File,
}

/// What the page has to do to its tree to have the vault's as it is now
/// ([`Vault::tree_since`](crate::Vault::tree_since)).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TreeChanges {
    /// Names the tree as it is now, to ask for what changes after it.
    pub revision: String,
    /// All of it: what was known before is not there to start from, or most of
    /// it changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub whole: Option<TreeNode>,
    /// The folders that list something else than before, each with all it lists
    /// now, outer ones first. The folders in them are given without what those
    /// list: it is as it was, or they are here themselves.
    pub folders: Vec<TreeNode>,
}

/// What a tree is built from: what is in the vault, by folder and by name, and
/// `clones`, the notes (the values) under each extra parent (the key).
pub(crate) struct Overlay<'a, Children, SameName> {
    pub entries: &'a BTreeMap<VaultPath, NodeKind>,
    pub notes: &'a BTreeMap<VaultPath, NoteIndex>,
    /// The settings of the folders that have any.
    pub folders: &'a BTreeMap<VaultPath, FolderSettings>,
    /// What is directly in a folder.
    pub children: Children,
    /// The notes with the same note name as this one, itself included, in
    /// order.
    pub same_name: SameName,
    pub clones: &'a BTreeMap<VaultPath, Vec<VaultPath>>,
    pub document_types: &'a DocumentTypes,
}

type Entries<'a> = Vec<(&'a VaultPath, NodeKind)>;

/// Builds the tree under the root from every indexed path and its kind, with
/// `clones` adding each note (the value) under its extra parents (the key).
pub(crate) fn build(
    entries: &BTreeMap<VaultPath, NodeKind>,
    notes: &BTreeMap<VaultPath, NoteIndex>,
    folders: &BTreeMap<VaultPath, FolderSettings>,
    clones: &BTreeMap<VaultPath, Vec<VaultPath>>,
    document_types: &DocumentTypes,
) -> TreeNode {
    let mut by_name: BTreeMap<String, Vec<&VaultPath>> = BTreeMap::new();
    for (path, kind) in entries {
        if *kind == NodeKind::Note {
            by_name
                .entry(name_key(path, document_types))
                .or_default()
                .push(path);
        }
    }
    let mut children: BTreeMap<VaultPath, Entries<'_>> = BTreeMap::new();
    for (path, kind) in entries {
        if let Some(parent) = path.parent() {
            children.entry(parent).or_default().push((path, *kind));
        }
    }
    let overlay = Overlay {
        entries,
        notes,
        folders,
        children: |folder: &VaultPath| children.get(folder).cloned().unwrap_or_default(),
        same_name: |note: &VaultPath| {
            by_name
                .get(&name_key(note, document_types))
                .into_iter()
                .flatten()
                .copied()
        },
        clones,
        document_types,
    };
    // The folders in a folder come after it, so that each is built once those
    // in it are, however deep they go.
    let mut built = HashMap::new();
    for (path, kind) in entries.iter().rev() {
        if *kind == NodeKind::Folder {
            let folder = overlay.folder_with(path, |folder| built.remove(folder));
            built.insert(path.clone(), folder);
        }
    }
    overlay.folder_with(&VaultPath::ROOT, |folder| built.remove(folder))
}

impl<'a, Children, SameName, Names> Overlay<'a, Children, SameName>
where
    Children: Fn(&VaultPath) -> Entries<'a>,
    SameName: Fn(&VaultPath) -> Names,
    Names: Iterator<Item = &'a VaultPath>,
{
    /// The folder at `path` with what it lists, but not what the folders in it
    /// do.
    pub fn folder(&self, path: &VaultPath) -> TreeNode {
        self.folder_with(path, |_| None)
    }

    /// [`folder`](Self::folder), with those of the folders in it that `built`
    /// gives as they are.
    fn folder_with(
        &self,
        path: &VaultPath,
        mut built: impl FnMut(&VaultPath) -> Option<TreeNode>,
    ) -> TreeNode {
        let folder_note = self.folder_note(path);
        let mut clones = Clones {
            lineage: Vec::new(),
            room: CLONES_SHOWN,
        };
        let mut nodes: Vec<TreeNode> = (self.children)(path)
            .into_iter()
            .filter(|(child, _)| Some(*child) != folder_note.as_ref())
            .map(|(child, kind)| match kind {
                NodeKind::Folder => built(child).unwrap_or_else(|| self.node(child, kind)),
                _ => self.file(child, kind, None, &mut clones),
            })
            .collect();
        let settings = self.folders.get(path);
        let items = settings.map_or(&[][..], |settings| &settings.items);
        let cloned: HashMap<&str, TreeNode> = items
            .iter()
            .filter_map(|item| Some((item.name()?, self.cloned(item, path, &mut clones)?)))
            .collect();
        let own = nodes.len();
        nodes.extend(self.clone_nodes(path, &mut clones));
        if let Some(note) = &folder_note {
            // A folder stands for its folder note in the UI, so clones that
            // name the folder note appear under the folder too. The notes in
            // the folder are there already.
            clones.lineage.push(note.clone());
            nodes.extend(
                self.clone_nodes(note, &mut clones)
                    .into_iter()
                    .filter(|clone| clone.path.parent().as_ref() != Some(path)),
            );
        }
        // One that the folder's settings have too is where those say.
        let mut at = 0;
        nodes.retain(|node| {
            at += 1;
            at <= own || !cloned.contains_key(&*clone_name(&node.path))
        });
        sort(&mut nodes);
        let (nodes, extras) = match items {
            [] => (nodes, Vec::new()),
            items => self.ordered(nodes, cloned, items),
        };
        TreeNode {
            children: nodes,
            extras,
            ..self.node(path, NodeKind::Folder)
        }
    }

    /// What `item`, one of the folder at `path`, shows that is elsewhere. `None`
    /// for no clone, and for one that leads nowhere, to what is in the folder
    /// anyway or to a folder around it.
    fn cloned(&self, item: &FolderItem, path: &VaultPath, clones: &mut Clones) -> Option<TreeNode> {
        let target = item.clone_of()?;
        let kind = *self.entries.get(&target)?;
        if target.parent().as_ref() == Some(path) || path.starts_with(&target) {
            return None;
        }
        Some(match kind {
            NodeKind::Folder => TreeNode {
                clone: true,
                clone_parent: Some(path.clone()),
                ..self.node(&target, kind)
            },
            _ => self.file(&target, kind, Some(path.clone()), clones),
        })
    }

    /// `nodes`, what a folder lists, and what is `cloned` there, by its name in
    /// `items`, in the order of those, and the separators and links that go
    /// between them.
    fn ordered(
        &self,
        nodes: Vec<TreeNode>,
        cloned: HashMap<&str, TreeNode>,
        items: &[FolderItem],
    ) -> (Vec<TreeNode>, Vec<TreeExtra>) {
        let names: HashSet<&str> = items.iter().filter_map(FolderItem::name).collect();
        let (named, rest): (Vec<_>, Vec<_>) = nodes
            .into_iter()
            .partition(|node| !node.clone && names.contains(&*node.name));
        let mut named: HashMap<String, TreeNode> = named
            .into_iter()
            .map(|node| (node.name.clone(), node))
            .collect();
        named.extend(
            cloned
                .into_iter()
                .map(|(name, node)| (name.to_owned(), node)),
        );
        let mut nodes = Vec::with_capacity(named.len() + rest.len());
        let mut extras = Vec::new();
        for item in items {
            match item {
                FolderItem::Entry {
                    name,
                    show_as,
                    inline,
                } => nodes.extend(named.remove(name).map(|node| TreeNode {
                    show_as: show_as.clone().filter(|name| self.has_name(&node, name)),
                    inline: *inline && node.kind == NodeKind::Folder,
                    ..node
                })),
                FolderItem::Separator { .. } | FolderItem::Link { .. } => extras.push(TreeExtra {
                    at: nodes.len(),
                    item: item.clone(),
                }),
                FolderItem::Other(_) => {}
            }
        }
        nodes.extend(rest);
        (nodes, extras)
    }

    /// Whether `name` is the title or an alias of the note at `node`, or of the
    /// folder note there: a note with a name chosen can become one.
    fn has_name(&self, node: &TreeNode, name: &str) -> bool {
        let note = node.folder_note.as_ref().unwrap_or(&node.path);
        self.notes.get(note).is_some_and(|note| {
            let title = note.title.iter();
            title.chain(&note.aliases).any(|known| known.trim() == name)
        })
    }

    fn chosen_note(&self, folder: &VaultPath) -> Option<VaultPath> {
        chosen_note_of(folder, self.folders, |note| self.is_note(note))
    }

    fn folder_note(&self, folder: &VaultPath) -> Option<VaultPath> {
        self.chosen_note(folder)
            .or_else(|| note_named_as(folder, self.document_types, |note| self.is_note(note)))
    }

    fn is_note(&self, path: &VaultPath) -> bool {
        self.entries.get(path) == Some(&NodeKind::Note)
    }

    /// The note or file at `path`, with the clones under it. `clones` is
    /// where it is one itself.
    fn file(
        &self,
        path: &VaultPath,
        kind: NodeKind,
        clone_parent: Option<VaultPath>,
        clones: &mut Clones,
    ) -> TreeNode {
        let mut nodes = Vec::new();
        let mut cut_short = false;
        if kind == NodeKind::Note && self.clones.contains_key(path) {
            clones.lineage.push(path.clone());
            // Cloning a folder note does not clone its physical folder subtree;
            // folder clones are outside the MVP. Its own clone children still
            // belong under every position of the note.
            let under = self.clones_under(path, clones).count();
            if under <= clones.room && clones.lineage.len() <= CLONES_DEEP {
                clones.room -= under;
                nodes = self.clone_nodes(path, clones);
            } else {
                cut_short = under > 0;
            }
            clones.lineage.pop();
            sort(&mut nodes);
        }
        TreeNode {
            clone: clone_parent.is_some(),
            clone_parent,
            cut_short,
            children: nodes,
            ..self.node(path, kind)
        }
    }

    /// The notes that are clones under `parent`. A cycle declared in properties
    /// must not recurse forever: its repeated position is simply not there.
    fn clones_under<'b>(
        &'b self,
        parent: &VaultPath,
        clones: &Clones,
    ) -> impl Iterator<Item = &'b VaultPath> {
        let notes = self.clones.get(parent).into_iter().flatten();
        notes.filter(|note| !clones.lineage.contains(note))
    }

    fn clone_nodes(&self, parent: &VaultPath, clones: &mut Clones) -> Vec<TreeNode> {
        let notes: Vec<&VaultPath> = self.clones_under(parent, clones).collect();
        notes
            .into_iter()
            .map(|note| self.file(note, NodeKind::Note, Some(parent.clone()), clones))
            .collect()
    }

    fn icon(&self, note: &VaultPath) -> Option<String> {
        self.notes.get(note)?.icon.clone()
    }

    /// What the entry at `path` says of itself, at home and without children.
    fn node(&self, path: &VaultPath, kind: NodeKind) -> TreeNode {
        let name_problem = match kind {
            _ if path.is_root() => None,
            NodeKind::Folder => NameProblem::of(path.name()),
            NodeKind::Note => self
                .document_types
                .note_name(path)
                .and_then(NameProblem::of),
            NodeKind::File => None,
        };
        let same_name = match kind {
            NodeKind::Note => (self.same_name)(path)
                .filter(|other| *other != path)
                .take(SAME_NAME_SHOWN)
                .cloned()
                .collect(),
            _ => Vec::new(),
        };
        let folder_note = match kind {
            NodeKind::Folder => self.folder_note(path),
            _ => None,
        };
        let is_folder = kind == NodeKind::Folder && !path.is_root();
        let settings = is_folder.then(|| self.folders.get(path)).flatten();
        TreeNode {
            name: path.name().to_owned(),
            path: path.clone(),
            kind,
            clone: false,
            clone_parent: None,
            name_problem,
            title: settings.and_then(|settings| settings.title.clone()),
            open: settings.is_some_and(|settings| settings.open == Some(true)),
            icon: match settings {
                Some(settings) => settings.icon.clone(),
                None => self.icon(path),
            },
            folder_note_chosen: is_folder && self.chosen_note(path).is_some(),
            folder_note_icon: folder_note.as_ref().and_then(|note| self.icon(note)),
            folder_note,
            same_name,
            cut_short: false,
            show_as: None,
            inline: false,
            extras: Vec::new(),
            children: Vec::new(),
        }
    }
}

/// Folders first, then by name.
fn sort(nodes: &mut [TreeNode]) {
    nodes.sort_by_cached_key(|node| by_name(node.kind, &node.name));
}

/// What two notes' names must share to collide: the note name, ignoring
/// case (files that differ only in case clash on Windows and macOS).
pub(crate) fn name_key(note: &VaultPath, document_types: &DocumentTypes) -> String {
    note_name_key(document_types.note_name(note).unwrap_or(note.name()))
}

/// [`name_key`] for a note name.
pub(crate) fn note_name_key(name: &str) -> String {
    name.to_lowercase()
}

/// The note inside `folder` that shares its name, trying the default note
/// type first and then every other registered note type.
pub(crate) fn note_named_as(
    folder: &VaultPath,
    document_types: &DocumentTypes,
    is_note: impl Fn(&VaultPath) -> bool,
) -> Option<VaultPath> {
    if folder.is_root() {
        return None;
    }
    document_types
        .note_extensions()
        .filter_map(|extension| folder.join(&format!("{}{extension}", folder.name())).ok())
        .find(|note| is_note(note))
}

/// The note inside `folder` that its settings in `folders` name as its folder
/// note, when it is there. The vault itself has none.
pub(crate) fn chosen_note_of(
    folder: &VaultPath,
    folders: &BTreeMap<VaultPath, FolderSettings>,
    is_note: impl Fn(&VaultPath) -> bool,
) -> Option<VaultPath> {
    if folder.is_root() {
        return None;
    }
    let index = folders.get(folder)?.index.as_ref()?;
    folder.join(index).ok().filter(is_note)
}
