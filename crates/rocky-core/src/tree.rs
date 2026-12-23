use std::collections::BTreeMap;

use serde::Serialize;

use crate::{DocumentTypes, NameProblem, VaultPath};

/// One node of the vault's tree: a folder, a note or another file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    /// The file or folder name (with its extension); empty for the root.
    pub name: String,
    pub path: VaultPath,
    pub kind: NodeKind,
    /// Whether this is an extra position from the note's `parents` property,
    /// rather than its home on disk (issue #69).
    #[serde(skip_serializing_if = "is_false")]
    pub clone: bool,
    /// The folder or note this clone position sits under. Absent at home.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clone_parent: Option<VaultPath>,
    /// What is wrong with the name of a note or folder that breaks the
    /// note-name rules (a file made outside Rocky), so it can be flagged.
    /// Serialized as the explanation.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "explain")]
    pub name_problem: Option<NameProblem>,
    /// A folder's folder note (ADR-0022): the note inside it that shares
    /// its name, `Projects/Projects.typ`, opened when the folder is opened.
    /// It is not listed among the folder's children.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_note: Option<VaultPath>,
    /// Other notes with this note's note name (ignoring case), so links to
    /// that name are ambiguous: the first [`SAME_NAME_SHOWN`] of them. Empty
    /// for folders, files and notes whose name is unique.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub same_name: Vec<VaultPath>,
    /// Folders first, then files, each by name ignoring case. Empty for
    /// files. Notes have the clone children whose `parents` name them.
    pub children: Vec<TreeNode>,
}

/// How many of the notes sharing a name each of them lists. A vault with a
/// `README` in every folder would otherwise list them all in every one.
const SAME_NAME_SHOWN: usize = 10;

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

/// Builds the tree under the root from every indexed path and its kind, with
/// `clones` adding each note (the value) under its extra parents (the key).
pub(crate) fn build(
    entries: &BTreeMap<VaultPath, NodeKind>,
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
    let mut children: BTreeMap<VaultPath, Vec<(&VaultPath, NodeKind)>> = BTreeMap::new();
    for (path, kind) in entries {
        if let Some(parent) = path.parent() {
            children.entry(parent).or_default().push((path, *kind));
        }
    }

    type Children<'a> = BTreeMap<VaultPath, Vec<(&'a VaultPath, NodeKind)>>;
    type ByName<'a> = BTreeMap<String, Vec<&'a VaultPath>>;
    struct Overlay<'a> {
        clones: &'a BTreeMap<VaultPath, Vec<VaultPath>>,
        document_types: &'a DocumentTypes,
    }

    fn clone_nodes(
        parent: &VaultPath,
        children: &Children<'_>,
        by_name: &ByName<'_>,
        overlay: &Overlay<'_>,
        lineage: &mut Vec<VaultPath>,
    ) -> Vec<TreeNode> {
        let mut nodes = Vec::new();
        for note in overlay.clones.get(parent).into_iter().flatten() {
            // A cycle declared in properties must not recurse forever. The
            // cycle's repeated position is simply not injected.
            if lineage.contains(note) {
                continue;
            }
            nodes.push(node(
                note,
                NodeKind::Note,
                Some(parent.clone()),
                children,
                by_name,
                overlay,
                lineage,
            ));
        }
        nodes
    }

    fn node(
        path: &VaultPath,
        kind: NodeKind,
        clone_parent: Option<VaultPath>,
        children: &Children<'_>,
        by_name: &ByName<'_>,
        overlay: &Overlay<'_>,
        lineage: &mut Vec<VaultPath>,
    ) -> TreeNode {
        let is_clone = clone_parent.is_some();
        let folder_note = (kind == NodeKind::Folder && !path.is_root() && !is_clone)
            .then(|| {
                folder_note_of(path, overlay.document_types, |note| {
                    children
                        .get(path)
                        .into_iter()
                        .flatten()
                        .any(|(child, kind)| *child == note && *kind == NodeKind::Note)
                })
            })
            .flatten();
        if kind == NodeKind::Note {
            lineage.push(path.clone());
        }
        // Cloning a folder note does not clone its physical folder subtree;
        // folder clones are outside the MVP. Its own clone children still
        // belong under every position of the note.
        let mut nodes: Vec<TreeNode> = if is_clone {
            Vec::new()
        } else {
            children
                .get(path)
                .into_iter()
                .flatten()
                .filter(|(child, _)| Some(*child) != folder_note.as_ref())
                .map(|(child, kind)| node(child, *kind, None, children, by_name, overlay, lineage))
                .collect()
        };
        nodes.extend(clone_nodes(path, children, by_name, overlay, lineage));
        if let Some(note) = &folder_note {
            // A folder stands for its folder note in the UI, so clones that
            // name the folder note appear under the folder too. The notes in
            // the folder are there already.
            lineage.push(note.clone());
            let clones = clone_nodes(note, children, by_name, overlay, lineage);
            nodes.extend(
                clones
                    .into_iter()
                    .filter(|clone| clone.path.parent().as_ref() != Some(path)),
            );
            lineage.pop();
        }
        if kind == NodeKind::Note {
            lineage.pop();
        }
        nodes.sort_by_cached_key(|node| {
            (
                node.kind != NodeKind::Folder,
                node.name.to_lowercase(),
                node.name.clone(),
            )
        });
        let name_problem = match kind {
            _ if path.is_root() => None,
            NodeKind::Folder => NameProblem::of(path.name()),
            NodeKind::Note => overlay
                .document_types
                .note_name(path)
                .and_then(NameProblem::of),
            NodeKind::File => None,
        };
        let same_name = match kind {
            NodeKind::Note => by_name
                .get(&name_key(path, overlay.document_types))
                .into_iter()
                .flatten()
                .filter(|other| **other != path)
                .take(SAME_NAME_SHOWN)
                .map(|other| (*other).clone())
                .collect(),
            _ => Vec::new(),
        };
        TreeNode {
            name_problem,
            same_name,
            name: path.name().to_owned(),
            path: path.clone(),
            kind,
            clone: is_clone,
            clone_parent,
            folder_note,
            children: nodes,
        }
    }

    let overlay = Overlay {
        clones,
        document_types,
    };
    node(
        &VaultPath::ROOT,
        NodeKind::Folder,
        None,
        &children,
        &by_name,
        &overlay,
        &mut Vec::new(),
    )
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
pub(crate) fn folder_note_of(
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

fn is_false(value: &bool) -> bool {
    !*value
}

fn explain<S: serde::Serializer>(
    problem: &Option<NameProblem>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    match problem {
        Some(problem) => serializer.collect_str(problem),
        None => serializer.serialize_none(),
    }
}
