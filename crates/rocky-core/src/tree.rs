use std::collections::BTreeMap;

use serde::Serialize;

use crate::{NameProblem, VaultPath};

/// One node of the vault's tree: a folder, a note or another file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    /// The file or folder name (with its extension); empty for the root.
    pub name: String,
    pub path: VaultPath,
    pub kind: NodeKind,
    /// What is wrong with the name of a note or folder that breaks the
    /// note-name rules (a file made outside Rocky), so it can be flagged.
    /// Serialized as the explanation.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "explain")]
    pub name_problem: Option<NameProblem>,
    /// The other notes with this note's note name (ignoring case), so links
    /// to that name are ambiguous. Empty for folders, files and notes whose
    /// name is unique.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub same_name: Vec<VaultPath>,
    /// Folders first, then files, each by name ignoring case. Empty for
    /// notes and files.
    pub children: Vec<TreeNode>,
}

/// The index's classification of a tree node (the glossary's Kind, plus
/// folders).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Folder,
    /// Any `.typ` file.
    Note,
    /// Every other file.
    File,
}

/// Builds the tree under the root from every indexed path and its kind.
pub(crate) fn build(entries: &BTreeMap<VaultPath, NodeKind>) -> TreeNode {
    let mut by_name: BTreeMap<String, Vec<&VaultPath>> = BTreeMap::new();
    for (path, kind) in entries {
        if *kind == NodeKind::Note {
            by_name.entry(name_key(path)).or_default().push(path);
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

    fn node(
        path: &VaultPath,
        kind: NodeKind,
        children: &Children<'_>,
        by_name: &ByName<'_>,
    ) -> TreeNode {
        let mut nodes: Vec<TreeNode> = children
            .get(path)
            .into_iter()
            .flatten()
            .map(|(child, kind)| node(child, *kind, children, by_name))
            .collect();
        nodes.sort_by(|a, b| {
            (a.kind != NodeKind::Folder)
                .cmp(&(b.kind != NodeKind::Folder))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        let name_problem = match kind {
            _ if path.is_root() => None,
            NodeKind::Folder => NameProblem::of(path.name()),
            NodeKind::Note => {
                NameProblem::of(path.name().strip_suffix(".typ").unwrap_or(path.name()))
            }
            NodeKind::File => None,
        };
        let same_name = match kind {
            NodeKind::Note => by_name
                .get(&name_key(path))
                .into_iter()
                .flatten()
                .filter(|other| **other != path)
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
            children: nodes,
        }
    }

    node(&VaultPath::ROOT, NodeKind::Folder, &children, &by_name)
}

/// What two notes' names must share to collide: the note name, ignoring
/// case (files that differ only in case clash on Windows and macOS).
pub(crate) fn name_key(note: &VaultPath) -> String {
    note_name_key(note.name().strip_suffix(".typ").unwrap_or(note.name()))
}

/// [`name_key`] for a note name.
pub(crate) fn note_name_key(name: &str) -> String {
    name.to_lowercase()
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
