//! Telling a page that shows the tree what changed in it, rather than sending
//! a large vault's whole tree again after each change.

use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};

use super::*;
use crate::folder_items::FolderItem;
use crate::tree::{Overlay, SAME_NAME_SHOWN, TreeChanges};

impl<S: Storage> Vault<S> {
    /// What changed in [`Vault::tree`] since `since`, the revision of an
    /// earlier answer. All of the tree without one, and when this vault does
    /// not know it, such as one from before the vault was opened again.
    pub fn tree_since(&mut self, since: Option<&str>) -> TreeChanges {
        let revision = self.tree_revision();
        match since.and_then(|since| self.folders_since(since)) {
            Some(folders) => TreeChanges {
                revision,
                whole: None,
                folders,
            },
            None => TreeChanges {
                revision,
                whole: Some(self.tree()),
                folders: Vec::new(),
            },
        }
    }

    /// The revision that [`Vault::tree_since`] would give now.
    pub fn tree_revision(&mut self) -> String {
        self.look_at_clones();
        format!("{}:{}", self.told.opening, self.index.place_count())
    }

    /// Notes which folders list other clones than when this was last called. A
    /// clone comes and goes with what is said in notes elsewhere.
    fn look_at_clones(&mut self) {
        let clones = self.clone_edges();
        if clones == self.told.clones {
            return;
        }
        let before = std::mem::replace(&mut self.told.clones, clones);
        for folder in clone_folders(&before).chain(clone_folders(&self.told.clones)) {
            self.index.touch(&folder);
        }
    }

    /// The folders that list something else since `since`, or `None` when that
    /// is not known or is most of the vault.
    fn folders_since(&self, since: &str) -> Option<Vec<TreeNode>> {
        let (opening, count) = since.rsplit_once(':')?;
        if opening != self.told.opening {
            return None;
        }
        let placed = self.index.placed_since(count.parse().ok()?)?;
        let overlay = Overlay {
            entries: self.index.entries(),
            notes: self.index.notes(),
            folders: self.index.folders(),
            children: |folder: &VaultPath| self.index.children(folder),
            same_name: |note: &VaultPath| self.notes_named_as(note),
            clones: &self.told.clones,
            document_types: &self.types,
        };
        let most = self.index.entries().len() / 2;
        let mut listed = 0;
        let mut folders = Vec::new();
        for path in self.listing_other(&placed) {
            if !self.is_folder(&path) {
                continue;
            }
            let folder = overlay.folder(&path);
            listed += folder.children.len();
            if listed > most {
                return None;
            }
            folders.push(folder);
        }
        Some(folders)
    }

    /// The folders that may list something else now that something else is at
    /// `placed`.
    fn listing_other(&self, placed: &BTreeSet<&VaultPath>) -> BTreeSet<VaultPath> {
        let mut folders = BTreeSet::new();
        let mut names = BTreeSet::new();
        for path in placed {
            folders.insert((*path).clone());
            let Some(parent) = path.parent() else {
                continue;
            };
            // The folder is listed with what its settings say.
            if path.name() == FOLDER_FILE {
                folders.extend(parent.parent());
            }
            if let Some(name) = self.types.note_name(path) {
                // The folder is listed with its folder note.
                let settings = self.index.folders().get(&parent);
                let chosen = settings.and_then(|settings| settings.index.as_deref());
                if name == parent.name() || chosen == Some(path.name()) {
                    folders.extend(parent.parent());
                }
                // Each note says which others have its name, the first few.
                if self
                    .notes_named_as(path)
                    .nth(SAME_NAME_SHOWN)
                    .is_none_or(|last| *path <= last)
                {
                    names.insert(name_key(path, &self.types));
                }
            }
            folders.insert(parent);
        }
        // A clone is listed with its icon and with those that have its name.
        let clones: HashSet<_> = self.told.clones.values().flatten().collect();
        let mut cloned = placed.iter().any(|path| clones.contains(path));
        for name in &names {
            for note in self.notes_with_key(name.clone()) {
                cloned = cloned || clones.contains(note);
                folders.extend(note.parent());
            }
        }
        if cloned {
            folders.extend(clone_folders(&self.told.clones));
        }
        // What is listed otherwise at its home is where it is cloned too.
        let shows_other = |target: &VaultPath| {
            placed.contains(target) || target.parent().is_some_and(|home| folders.contains(&home))
        };
        let showing: Vec<VaultPath> = self
            .index
            .folders()
            .iter()
            .filter(|(_, settings)| {
                let mut targets = settings.items.iter().filter_map(FolderItem::clone_of);
                targets.any(|target| shows_other(&target))
            })
            .map(|(folder, _)| folder.clone())
            .collect();
        folders.extend(showing);
        folders
    }

    /// The notes with the note name of the one at `path`, in order.
    fn notes_named_as<'a>(
        &'a self,
        path: &VaultPath,
    ) -> impl Iterator<Item = &'a VaultPath> + use<'a, S> {
        self.notes_with_key(name_key(path, &self.types))
    }

    fn notes_with_key(&self, key: String) -> impl Iterator<Item = &VaultPath> + use<'_, S> {
        self.index
            .named(&key, &self.types)
            .iter()
            .filter(move |path| {
                self.index.kind(path) == Some(NodeKind::Note) && name_key(path, &self.types) == key
            })
    }
}

/// The folders that list clones, at any depth.
fn clone_folders(
    clones: &BTreeMap<VaultPath, Vec<VaultPath>>,
) -> impl Iterator<Item = VaultPath> + '_ {
    clones
        .keys()
        .flat_map(|parent| [Some(parent.clone()), parent.parent()])
        .flatten()
}

/// What was told of the tree so far.
#[derive(Default)]
pub(super) struct Told {
    /// Tells this opening of a vault, or its index since that was last built
    /// anew, from any other, by this program or an earlier run of it: a browser
    /// may still have a tree from then.
    opening: String,
    /// The [`Vault::clone_edges`] when the tree was last asked for.
    clones: BTreeMap<VaultPath, Vec<VaultPath>>,
}

impl Told {
    pub fn new() -> Self {
        static OPENINGS: AtomicU64 = AtomicU64::new(0);
        let count = OPENINGS.fetch_add(1, Ordering::Relaxed);
        // A browser's worker has no clock here, and nothing outlives it.
        #[cfg(not(target_arch = "wasm32"))]
        let started = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        #[cfg(target_arch = "wasm32")]
        let started = 0;
        Self {
            opening: format!("{started:x}.{count}"),
            clones: BTreeMap::new(),
        }
    }
}
