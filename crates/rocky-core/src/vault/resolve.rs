//! What a link points at, and how to write one.

use super::*;

impl<S> Vault<S> {
    /// The resolved clone edges in the current index: each extra parent to
    /// the notes that declared it. A note's physical parent is not an extra
    /// position, nor is the note itself. Missing and ambiguous targets add
    /// no edge; cycles are cut when the tree is walked.
    pub(super) fn clone_edges(&self) -> BTreeMap<VaultPath, Vec<VaultPath>> {
        let mut edges: BTreeMap<VaultPath, Vec<VaultPath>> = BTreeMap::new();
        for (note, index) in self.index.notes() {
            for link in &index.parents {
                let Some(parent) = self.resolve_parent(note, &link.target) else {
                    continue;
                };
                if parent == *note || note.parent().as_ref() == Some(&parent) {
                    continue;
                }
                edges.entry(parent).or_default().push(note.clone());
            }
        }
        for notes in edges.values_mut() {
            notes.sort();
            notes.dedup();
        }
        edges
    }

    /// The place in the tree that `path`, a folder or note, is: a folder with
    /// a folder note is one place with it (ADR-0022), named by the note.
    pub(super) fn place(&self, path: VaultPath) -> VaultPath {
        self.folder_note(&path).unwrap_or(path)
    }

    /// Resolves one `parents` target to a folder or note, by the
    /// [`place`](Self::place) it is. Targets use the
    /// same rooted, relative, name and unique-suffix forms as note links;
    /// `/` names the vault root. Files and ambiguous targets are not parents.
    /// The path a note had before it became a folder note (`/X.typ` for
    /// `X/X.typ`) still names it, as its path without the extension does.
    pub(super) fn resolve_parent(&self, from: &VaultPath, target: &str) -> Option<VaultPath> {
        let find = || {
            let mut candidates = self.parent_candidates(from, target);
            (candidates.len() == 1).then(|| candidates.remove(0))
        };
        // Told apart from what a link leads to, which may be another thing.
        match is_from_anywhere(target) && self.is_crowded(target) {
            true => self.index.known(format!("\0{target}"), find),
            false => find(),
        }
    }

    /// The folders and notes that `target` may name as a parent, sorted: it is
    /// one when there is only one.
    fn parent_candidates(&self, from: &VaultPath, target: &str) -> Vec<VaultPath> {
        let candidates = self.places_named(from, target);
        if candidates.len() == 1 {
            return candidates;
        }
        let Some(stem) = self.types.note_stem(target) else {
            return candidates;
        };
        let moved = self.places_named(from, &format!("{stem}/{}", last_segment(target)));
        if moved.len() == 1 || candidates.is_empty() {
            return moved;
        }
        candidates
    }

    /// What `target`, an entry of `parents` in the note at `from`, leads to.
    pub fn resolve_parent_link(&self, from: &VaultPath, target: &str) -> ParentResolution {
        let mut candidates = self.parent_candidates(from, target);
        match candidates.len() {
            0 => ParentResolution::Missing,
            1 => {
                let path = candidates.remove(0);
                if self.index.kind(&path) == Some(NodeKind::Note) {
                    ParentResolution::Resolved { path }
                } else {
                    ParentResolution::Folder { path }
                }
            }
            _ => ParentResolution::Ambiguous { candidates },
        }
    }

    /// [`parent_candidates`](Self::parent_candidates) with `target` as it is.
    fn places_named(&self, from: &VaultPath, target: &str) -> Vec<VaultPath> {
        if target.is_empty() {
            return Vec::new();
        }
        if target.starts_with("./") || target.starts_with("../") {
            let folder = from.parent().unwrap_or(VaultPath::ROOT);
            let path = join_relative(&folder, target);
            return path
                .and_then(|path| self.exact_parent(&path))
                .into_iter()
                .collect();
        }
        if target.starts_with('/') {
            return VaultPath::new(target)
                .ok()
                .and_then(|path| self.exact_parent(&path))
                .into_iter()
                .collect();
        }

        let mut candidates = match self.by_name_or_path(target) {
            Resolution::Resolved(path) if self.index.kind(&path) == Some(NodeKind::Note) => {
                vec![path]
            }
            Resolution::Ambiguous(paths) => paths
                .into_iter()
                .filter(|path| self.index.kind(path) == Some(NodeKind::Note))
                .collect(),
            _ => Vec::new(),
        };
        let folders: Vec<VaultPath> = self
            .index
            .named(last_segment(target), &self.types)
            .iter()
            .filter(|path| {
                self.index.kind(path) == Some(NodeKind::Folder) && ends_with(path.as_str(), target)
            })
            .cloned()
            .collect();
        // A folder with this very name wins over a note with it in another
        // case, or as an alias.
        if !folders.is_empty() {
            candidates.retain(|note| {
                let stem = self.types.note_stem(note.as_str());
                ends_with(note.as_str(), target) || stem.is_some_and(|s| ends_with(s, target))
            });
        }
        candidates.extend(folders.into_iter().map(|folder| self.place(folder)));
        candidates.sort();
        candidates.dedup();
        self.one_drawing(&mut candidates);
        candidates
    }

    /// What `link`, in the note at `from`, points at, when it is one thing.
    pub(super) fn follow(&self, from: &VaultPath, link: &Link) -> Option<VaultPath> {
        if matches!(link.syntax, LinkSyntax::Parent(_)) {
            return self.resolve_parent(from, &link.target);
        }
        self.leads_to(from, &link.target)
    }

    /// The one thing that [`resolve_target`](Self::resolve_target) finds.
    pub(super) fn leads_to(&self, from: &VaultPath, target: &str) -> Option<VaultPath> {
        let path = Target::parse(target).path;
        if is_from_anywhere(path) {
            return self.one_named(path);
        }
        match self.resolve_target(from, target) {
            Resolution::Resolved(path) => Some(path),
            _ => None,
        }
    }

    /// The one thing that [`by_name_or_path`](Self::by_name_or_path) finds.
    fn one_named(&self, path: &str) -> Option<VaultPath> {
        let find = || match self.by_name_or_path(path) {
            Resolution::Resolved(path) => Some(path),
            _ => None,
        };
        match self.is_crowded(path) {
            true => self.index.known(path.to_owned(), find),
            false => find(),
        }
    }

    /// Whether many files or notes have the name that `target` ends in.
    fn is_crowded(&self, target: &str) -> bool {
        const MANY: usize = 16;
        let named = self.index.named(last_segment(target), &self.types).len();
        named > MANY || named == 0 && self.index.with_alias(target, &self.types).len() > MANY
    }

    /// The `parents` target for the folder or note at `path`, written in the
    /// note at `from`, in the workspace setting's style.
    pub(super) fn parent_target(&self, from: &VaultPath, path: &VaultPath) -> String {
        let from_root = format!("/{path}");
        let candidates = match self.settings.link_target {
            LinkTargetStyle::Shortest => {
                let segments: Vec<&str> = path.segments().collect();
                (0..segments.len())
                    .rev()
                    .flat_map(|start| {
                        let suffix = segments[start..].join("/");
                        let stem = self.types.note_stem(&suffix).map(str::to_owned);
                        stem.into_iter().chain([suffix])
                    })
                    .collect()
            }
            LinkTargetStyle::VaultRoot => Vec::new(),
            LinkTargetStyle::Relative => vec![relative_target(from, path)],
        };
        candidates
            .into_iter()
            .find(|target| self.resolve_parent(from, target).as_ref() == Some(path))
            .unwrap_or(from_root)
    }

    /// The folder or note at an explicit `path`, accepting a note without
    /// its `.typ` suffix. A folder and a note beside it with the same stem
    /// are ambiguous, as they are elsewhere in link resolution.
    pub(super) fn exact_parent(&self, path: &VaultPath) -> Option<VaultPath> {
        if path.is_root() {
            return Some(VaultPath::ROOT);
        }
        let mut candidates = match self.index.kind(path) {
            Some(NodeKind::Folder | NodeKind::Note) => vec![self.place(path.clone())],
            _ => Vec::new(),
        };
        if !self.types.is_note(path) {
            for extension in self.types.note_extensions() {
                if let Ok(note) = VaultPath::new(&format!("{path}{extension}"))
                    && self.index.kind(&note) == Some(NodeKind::Note)
                    && !candidates.contains(&note)
                {
                    candidates.push(note);
                }
            }
        }
        candidates.sort();
        self.one_drawing(&mut candidates);
        (candidates.len() == 1).then(|| candidates.remove(0))
    }

    /// What the link `target`, written in the note at `from`, points at
    /// (ADR-0021, ADR-0030). The target is the destination string, in one of
    /// four forms:
    ///
    /// - a bare note name (`Ideas`), matching note names and the names of
    ///   other files (`report.pdf`), and an alias when nothing has the name;
    /// - the shortest unique path (`Work/Ideas`), matching the end of a
    ///   path at a folder boundary, with or without `.typ`;
    /// - a vault-root path (`/Work/Ideas.typ`);
    /// - a path relative to `from`'s folder (`../Work/Ideas.typ`).
    ///
    /// A target that matches several notes or files is ambiguous, never
    /// resolved silently. A name in another case matches when none has the
    /// case written. An optional `#heading` follows the target; a heading
    /// alone (`#intro`) points into `from` itself. In a Typst note the
    /// fragment matches a heading's label first and its text second (issue
    /// #63), both exactly; see [`match_markdown_heading`] for a Markdown note.
    /// The [`ResolvedLink`] carries the heading it matched, or none when the
    /// fragment matches nothing.
    pub fn resolve_link(&self, from: &VaultPath, target: &str) -> ResolvedLink {
        let resolution = self.resolve_target(from, target);
        let heading = Target::parse(target)
            .heading
            .and_then(|fragment| match &resolution {
                Resolution::Resolved(note) => {
                    let headings: &[Heading] = self
                        .index
                        .notes()
                        .get(note)
                        .map_or(&[], |note| &note.headings);
                    if self.is_markdown(note) {
                        match_markdown_heading(headings, fragment).cloned()
                    } else {
                        match_heading(headings, fragment).cloned()
                    }
                }
                _ => None,
            });
        ResolvedLink {
            resolution,
            heading,
        }
    }

    /// What [`resolve_link`](Self::resolve_link) finds, without looking for
    /// the heading.
    pub(super) fn resolve_target(&self, from: &VaultPath, target: &str) -> Resolution {
        let Target { path, heading } = Target::parse(target);
        if path.is_empty() {
            match heading {
                Some(_) => Resolution::Resolved(from.clone()),
                None => Resolution::Missing,
            }
        } else if path.starts_with("./") || path.starts_with("../") {
            let folder = from.parent().unwrap_or(VaultPath::ROOT);
            join_relative(&folder, path).map_or(Resolution::Missing, |path| self.at_path(&path))
        } else if path.starts_with('/') {
            VaultPath::new(path).map_or(Resolution::Missing, |path| self.at_path(&path))
        } else {
            self.by_name_or_path(path)
        }
    }

    /// The note or file at `path`, with or without its note extension; in
    /// another case when there is none in the case written.
    pub(super) fn at_path(&self, path: &VaultPath) -> Resolution {
        match self.exact(path) {
            Resolution::Missing => {
                let path = path.as_str().to_lowercase();
                self.resolution(self.files_named(&path, |entry| {
                    ends_with_folded(entry, &path) && entry.to_lowercase() == path
                }))
            }
            found => found,
        }
    }

    /// The note or file at `path`, or notes at `path` plus a registered
    /// note extension.
    pub(super) fn exact(&self, path: &VaultPath) -> Resolution {
        let is_file = matches!(self.index.kind(path), Some(NodeKind::Note | NodeKind::File));
        if is_file {
            return Resolution::Resolved(path.clone());
        }
        if path.is_root() || self.types.document_type(path).is_some() {
            return Resolution::Missing;
        }
        let mut candidates: Vec<VaultPath> = self
            .types
            .note_extensions()
            .filter_map(|extension| VaultPath::new(&format!("{path}{extension}")).ok())
            .filter(|note| self.index.kind(note) == Some(NodeKind::Note))
            .collect();
        candidates.dedup();
        self.resolution(candidates)
    }

    /// The notes and files whose path ends with `path` (with or without its
    /// note extension) at a folder boundary. A name in the case written wins
    /// over one in another case, and any name over an alias: the notes with a
    /// bare name as an alias are looked at last.
    pub(super) fn by_name_or_path(&self, path: &str) -> Resolution {
        let named = self.files_named(path, |entry| ends_with(entry, path));
        if !named.is_empty() {
            return self.resolution(named);
        }
        let folded = path.to_lowercase();
        let named = self.files_named(path, |entry| ends_with_folded(entry, &folded));
        if !named.is_empty() || path.contains('/') {
            return self.resolution(named);
        }
        let aliased = self.index.with_alias(path, &self.types).iter();
        let aliased: Vec<VaultPath> = aliased
            .filter(|note| !self.is_unfilled(note, path))
            .cloned()
            .collect();
        let exact: Vec<VaultPath> = aliased
            .iter()
            .filter(|note| {
                let note = self.index.notes().get(*note);
                note.is_some_and(|note| note.aliases.iter().any(|alias| alias == path))
            })
            .cloned()
            .collect();
        self.resolution(if exact.is_empty() { aliased } else { exact })
    }

    /// The notes and files with the name `path` ends in, in any case, whose
    /// path `matches`, with or without its note extension.
    pub(super) fn files_named(&self, path: &str, matches: impl Fn(&str) -> bool) -> Vec<VaultPath> {
        self.index
            .named(last_segment(path), &self.types)
            .iter()
            .filter(|entry| {
                let whole = matches(entry.as_str());
                let stem = || self.types.note_stem(entry.as_str());
                // The kind last: looking it up takes longer than the rest.
                (whole || stem().is_some_and(&matches))
                    && match self.index.kind(entry) {
                        None | Some(NodeKind::Folder) => false,
                        Some(NodeKind::Note) => true,
                        Some(NodeKind::File) => whole,
                    }
            })
            .cloned()
            .collect()
    }

    /// What a link that matches `candidates` resolves to.
    fn resolution(&self, mut candidates: Vec<VaultPath>) -> Resolution {
        candidates.sort();
        candidates.dedup();
        self.one_drawing(&mut candidates);
        match candidates.len() {
            0 => Resolution::Missing,
            1 => Resolution::Resolved(candidates.remove(0)),
            _ => Resolution::Ambiguous(candidates),
        }
    }

    /// An Obsidian drawing and the `.excalidraw` file beside it that it
    /// converts to are one drawing (ADR-0038): of the two, the `.excalidraw`
    /// file stays in `candidates`, which are sorted, once there is a drawing in it. So links work
    /// all through a conversion, however it ends, and after the original is
    /// restored from the trash.
    fn one_drawing(&self, candidates: &mut Vec<VaultPath>) {
        if candidates.len() < 2 {
            return;
        }
        let kind = |path: &VaultPath| self.index.notes().get(path)?.drawing;
        let mut same = BTreeSet::new();
        for path in candidates.iter() {
            if kind(path) != Some(DrawingKind::Obsidian) {
                continue;
            }
            let Some(drawing) =
                converted_path(path).filter(|to| candidates.binary_search(to).is_ok())
            else {
                continue;
            };
            same.insert(if kind(&drawing) == Some(DrawingKind::Excalidraw) {
                path.clone()
            } else {
                drawing
            });
        }
        candidates.retain(|path| !same.contains(path));
    }

    /// The target a new link to `path`, written in the note at `from`, should
    /// carry, in the workspace setting's style (ADR-0021): the shortest
    /// target (the bare note name when it is unique, else the shortest
    /// unique path), a vault-root path (`/Work/Ideas.typ`) or a path
    /// relative to `from` (`../Work/Ideas.typ`). An optional `#heading`
    /// follows the target; this is the target without one.
    pub fn link_target(&self, from: &VaultPath, path: &VaultPath) -> String {
        self.link_target_as(from, path, self.link_syntax(from))
    }

    /// The syntax a new link written in the note at `from` takes: Typst's
    /// `#link` in a Typst note, and in a Markdown note the workspace's choice
    /// of wikilink or Markdown link (ADR-0031). An element of a drawing gets a
    /// wikilink (ADR-0038).
    pub fn link_syntax(&self, from: &VaultPath) -> LinkSyntax {
        match self.header_format(from) {
            HeaderFormat::Typst => return LinkSyntax::Typst,
            HeaderFormat::Drawing => return LinkSyntax::ElementWikilink,
            HeaderFormat::Markdown => {}
        }
        match self.settings.markdown_links {
            MarkdownLinks::Wikilink => LinkSyntax::Wikilink,
            MarkdownLinks::Markdown => LinkSyntax::Markdown,
        }
    }

    /// [`link_target`](Self::link_target) for a link written in `syntax`.
    /// A Markdown link names the target's own extension (`Ideas.md`,
    /// `Paper.typ`); a wikilink leaves out `.md` and keeps any other. In the
    /// properties of a Typst note, it names a note as the note's `#link`s do.
    pub(super) fn link_target_as(
        &self,
        from: &VaultPath,
        path: &VaultPath,
        syntax: LinkSyntax,
    ) -> String {
        let syntax = match syntax {
            LinkSyntax::Property(_) if self.header_format(from) == HeaderFormat::Typst => {
                LinkSyntax::Typst
            }
            _ => syntax,
        };
        let target = match self.settings.link_target {
            // A page finds a file by its path alone.
            _ if matches!(syntax, LinkSyntax::Html | LinkSyntax::Hyperlink) => {
                relative_target(from, path)
            }
            _ if syntax == LinkSyntax::ElementFile => format!("/{path}"),
            LinkTargetStyle::Shortest => self.shortest_target(path, syntax),
            LinkTargetStyle::VaultRoot => format!("/{}", path),
            LinkTargetStyle::Relative => relative_target(from, path),
        };
        match syntax {
            LinkSyntax::Wikilink | LinkSyntax::ElementWikilink | LinkSyntax::Property(_) => {
                self.without_md(from, path, target)
            }
            LinkSyntax::Typst
            | LinkSyntax::TypstPath
            | LinkSyntax::Markdown
            | LinkSyntax::Html
            | LinkSyntax::ElementPath
            | LinkSyntax::ElementFile
            | LinkSyntax::Hyperlink
            | LinkSyntax::CellWikilink
            | LinkSyntax::Parent(_) => target,
        }
    }

    /// `target` without a trailing `.md`, when what is left still resolves
    /// to `path` from `from`: a wikilink leaves the extension out (ADR-0031).
    pub(super) fn without_md(&self, from: &VaultPath, path: &VaultPath, target: String) -> String {
        match target.strip_suffix(".md") {
            Some(bare)
                if self.is_markdown(path) && self.leads_to(from, bare).as_ref() == Some(path) =>
            {
                bare.to_owned()
            }
            _ => target,
        }
    }

    /// The shortest target for `path`: its name or, when others share it, the
    /// shortest end of its path that resolves to exactly this file. A note's suffix drops its document
    /// type's extension (`Work/Ideas`, not `Work/Ideas.typ`), except in a
    /// Markdown link or a wikilink to a note that is not Markdown, which keep
    /// it (ADR-0031).
    pub(super) fn shortest_target(&self, path: &VaultPath, syntax: LinkSyntax) -> String {
        let depth = path.segments().count();
        for start in (0..depth).rev() {
            if let Some(target) = self.target_from(path, start, syntax) {
                return target;
            }
        }
        // Another path ends with this whole one, as `Work/Ideas.typ` does
        // with `Ideas.typ`: only the path from the vault root is its own.
        format!("/{path}")
    }

    /// The end of `path` from its segment `start` on, as `syntax` writes it,
    /// when it resolves to exactly this file.
    pub(super) fn target_from(
        &self,
        path: &VaultPath,
        start: usize,
        syntax: LinkSyntax,
    ) -> Option<String> {
        let keeps_extension = match syntax {
            // A cell gets the names the link picker gives it.
            LinkSyntax::Typst
            | LinkSyntax::TypstPath
            | LinkSyntax::CellWikilink
            | LinkSyntax::Parent(_) => false,
            LinkSyntax::Markdown
            | LinkSyntax::Html
            | LinkSyntax::Hyperlink
            | LinkSyntax::ElementPath
            | LinkSyntax::ElementFile => true,
            LinkSyntax::Wikilink | LinkSyntax::ElementWikilink | LinkSyntax::Property(_) => {
                !self.is_markdown(path)
            }
        };
        let segments: Vec<&str> = path.segments().collect();
        let suffix = segments[start..].join("/");
        let bare = self.types.note_stem(&suffix).unwrap_or(suffix.as_str());
        // The bare name first (a note's shortest form), then the suffix as it
        // is on disk (a file's name).
        let candidates: &[&str] = if keeps_extension {
            &[suffix.as_str()]
        } else {
            &[bare, suffix.as_str()]
        };
        candidates
            .iter()
            .find(|candidate| {
                // `Note: a` alone would be a link out of the vault.
                !has_url_scheme(candidate) && self.one_named(candidate).as_ref() == Some(path)
            })
            .map(|candidate| (*candidate).to_owned())
    }
}

/// Whether `target` names the same thing in every note, by a name or the end of
/// a path.
fn is_from_anywhere(target: &str) -> bool {
    !target.is_empty()
        && !["/", "./", "../"]
            .iter()
            .any(|start| target.starts_with(start))
}

/// Whether the path `entry` in lower case ends with `tail`, which is.
fn ends_with_folded(entry: &str, tail: &str) -> bool {
    if !entry.is_ascii() {
        return ends_with(&entry.to_lowercase(), tail);
    }
    let (entry, tail) = (entry.as_bytes(), tail.as_bytes());
    entry.len().checked_sub(tail.len()).is_some_and(|start| {
        (start == 0 || entry[start - 1] == b'/') && entry[start..].eq_ignore_ascii_case(tail)
    })
}

/// Whether the path `entry` is `tail` or ends with it at a folder boundary.
pub(super) fn ends_with(entry: &str, tail: &str) -> bool {
    entry
        .strip_suffix(tail)
        .is_some_and(|head| head.is_empty() || head.ends_with('/'))
}

pub(super) fn last_segment(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or_default()
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use crate::MemoryStorage;

    /// What is remembered of names that many files share is what looking for
    /// them finds, after every kind of change.
    #[test]
    fn a_crowded_name_leads_where_it_says() {
        let path = |path: &str| VaultPath::new(path).unwrap();
        let on = br#"{ "enabledPlugins": ["markdown", "excalidraw"] }"#;
        let text = "---\naliases: [Same, same]\n---\n";
        let mut files = vec![(".rocky/settings.json".to_owned(), on.to_vec())];
        for at in 0..20 {
            files.push((format!("p{at}/Readme.md"), text.into()));
            files.push((format!("p{at}/LICENSE"), Vec::new()));
        }
        let files = files
            .iter()
            .map(|(path, bytes)| (path.as_str(), bytes.as_slice()));
        pollster::block_on(async {
            let mut vault = Vault::open(MemoryStorage::with_files(files)).await.unwrap();
            let targets = [
                "Readme",
                "readme",
                "p1/Readme",
                "P1/readme",
                "p1/Readme.md",
                "q/Readme",
                "LICENSE",
                "p1/LICENSE",
                "same",
                "Same",
                "SAME",
                "p2",
                "p1",
                "Readme#a",
                "./Readme",
                "/p1/readme",
            ];
            let drawing = "---\nexcalidraw-plugin: parsed\n---\n";
            let sketch = br#"{"type":"excalidraw","elements":[]}"#;
            for step in 0..9 {
                match step {
                    1 => vault.write_note(&path("p1/Readme.md"), "").await.unwrap(),
                    2 => _ = vault.rename(&path("p1/Readme.md"), "Other").await.unwrap(),
                    3 => _ = vault.create_note(&path("p1"), "Readme").await.unwrap(),
                    4 => vault.trash(&path("p2")).await.unwrap(),
                    5 => {
                        vault.create_folder(&VaultPath::ROOT, "q").await.unwrap();
                        vault.create_folder(&path("q"), "Readme").await.unwrap();
                    }
                    6 => {
                        for at in 3..19 {
                            vault
                                .trash(&path(&format!("p{at}/Readme.md")))
                                .await
                                .unwrap();
                        }
                    }
                    7 => {
                        vault
                            .storage
                            .write(&path("p1/Readme.excalidraw"), sketch)
                            .await
                            .unwrap();
                        vault.rescan().await.unwrap();
                    }
                    8 => {
                        let note = vault
                            .index
                            .notes()
                            .keys()
                            .find(|note| note.name() == "Readme.md");
                        let note = note.unwrap().clone();
                        vault.write_note(&note, drawing).await.unwrap();
                    }
                    _ => {}
                }
                for from in ["p1/x.md", "q/x.md"].map(path) {
                    for target in targets {
                        let found = match vault.resolve_target(&from, target) {
                            Resolution::Resolved(path) => Some(path),
                            _ => None,
                        };
                        assert_eq!(vault.leads_to(&from, target), found, "{target} at {step}");
                        let mut parents = vault.parent_candidates(&from, target);
                        let parent = (parents.len() == 1).then(|| parents.remove(0));
                        assert_eq!(
                            vault.resolve_parent(&from, target),
                            parent,
                            "{target} at {step}"
                        );
                    }
                }
            }
        });
    }
}
