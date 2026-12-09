use std::collections::BTreeMap;

use serde::Serialize;

use crate::VaultPath;

/// One node of the vault's tree: a folder, a note or another file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    /// The file or folder name (with its extension); empty for the root.
    pub name: String,
    pub path: VaultPath,
    pub kind: NodeKind,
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
        TreeNode {
            name: path.name().to_owned(),
            path: path.clone(),
            kind,
            children: nodes,
        }
    }

    node(&VaultPath::ROOT, NodeKind::Folder, &children)
}
