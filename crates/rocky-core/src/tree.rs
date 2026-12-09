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
    let mut children: BTreeMap<VaultPath, Vec<(&VaultPath, NodeKind)>> = BTreeMap::new();
    for (path, kind) in entries {
        if let Some(parent) = path.parent() {
            children.entry(parent).or_default().push((path, *kind));
        }
    }

    fn node(
        path: &VaultPath,
        kind: NodeKind,
        children: &BTreeMap<VaultPath, Vec<(&VaultPath, NodeKind)>>,
    ) -> TreeNode {
        let mut nodes: Vec<TreeNode> = children
            .get(path)
            .into_iter()
            .flatten()
            .map(|(child, kind)| node(child, *kind, children))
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
        TreeNode {
            name_problem,
            name: path.name().to_owned(),
            path: path.clone(),
            kind,
            children: nodes,
        }
    }

    node(&VaultPath::ROOT, NodeKind::Folder, &children)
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
