//! Renaming and moving files, and updating the links to them.

use super::*;

impl<S: Storage> Vault<S> {
    /// Renames a note, file or folder, returning its new path. All but folders
    /// take a name without their extension, which stays. A folder and the note with
    /// its name (ADR-0022) are renamed together, but one that was chosen as the
    /// folder note keeps its own name (ADR-0043).
    pub async fn rename(&mut self, path: &VaultPath, name: &str) -> Result<VaultPath> {
        let moves = self.rename_moves(path, name).await?;
        let kind = self.index.kind(path);
        for (from, to) in &moves {
            self.move_entry(from, to).await?;
            // The name typed for a file without an extension can give it one.
            if kind == Some(NodeKind::File)
                && (split_extension(from.name()).1.is_empty() || to.name() == FOLDER_FILE)
            {
                self.index_unread(to).await;
            }
        }
        Ok(match (kind, moves.first(), moves.last()) {
            // A folder's new path is its own move's destination; a note's
            // new path is the last move's — a folder note's ends up inside
            // the renamed folder.
            (Some(NodeKind::Folder), Some((_, to)), _) => to.clone(),
            (_, _, Some((_, to))) => to.clone(),
            _ => path.clone(),
        })
    }

    /// The moves [`Vault::rename`] would make, in order: what it plans to
    /// pass to [`Vault::move_entry`], with the same validation and errors
    /// (issue #67). Empty when the rename changes nothing.
    pub async fn rename_moves(
        &self,
        path: &VaultPath,
        name: &str,
    ) -> Result<Vec<(VaultPath, VaultPath)>> {
        let kind = match self.index.kind(path) {
            Some(kind) => kind,
            None => return Err(Error::NotFound(path.clone())),
        };
        if kind == NodeKind::File {
            let (stem, extension) = split_extension(path.name());
            check_name(name)?;
            if stem == name {
                return Ok(Vec::new());
            }
            let parent = path.parent().unwrap_or(VaultPath::ROOT);
            let target = self.new_child(&parent, name, extension).await?;
            if let Some(name) = self.types.note_name(&target) {
                self.check_unique(name, None)?;
            }
            return Ok(vec![(path.clone(), target)]);
        }
        check_name(name)?;
        let folder = match kind {
            NodeKind::Folder => Some(path.clone()),
            _ if self.goes_with_folder(path) => path.parent(),
            _ => None,
        };
        let Some(folder) = folder else {
            let extension = self
                .types
                .extension(path)
                .ok_or_else(|| Error::NotANote(path.clone()))?
                .to_owned();
            if path.name() == format!("{name}{extension}") {
                return Ok(Vec::new());
            }
            let parent = path.parent().unwrap_or(VaultPath::ROOT);
            let target = self.new_child(&parent, name, &extension).await?;
            self.check_unique(name, Some(path))?;
            return Ok(vec![(path.clone(), target)]);
        };
        if folder.name() == name {
            return Ok(Vec::new());
        }
        let note = self
            .folder_note(&folder)
            .filter(|note| self.goes_with_folder(note));
        let parent = folder.parent().unwrap_or(VaultPath::ROOT);
        let target = self.new_child(&parent, name, "").await?;
        if let Some(note) = &note {
            self.check_unique(name, Some(note))?;
        }
        let note_extension = note
            .as_ref()
            .and_then(|note| self.types.extension(note))
            .unwrap_or_default();
        let renamed_note = format!("{name}{note_extension}");
        if note.is_some() {
            // The note's new name must be free inside the folder too.
            let inside = folder.join(&renamed_note)?;
            if self.storage.stat(&inside).await?.is_some() {
                return Err(Error::AlreadyExists(inside));
            }
        }
        let mut moves = vec![(folder, target.clone())];
        let Some(note) = note else {
            return Ok(moves);
        };
        let moved = target.join(note.name())?;
        let note_target = target.join(&renamed_note)?;
        moves.push((moved, note_target));
        Ok(moves)
    }

    /// Moves the note, file or folder at `path` into `folder`, and returns
    /// its new path. A note keeps its name, so its file keeps its name too.
    /// A folder and the note with its name (ADR-0022) move together, whichever
    /// of the two is moved; one that was chosen as its folder note leaves it.
    /// Fails with [`Error::InvalidPath`] for the root or a
    /// folder moved into itself or inside it, [`Error::NotFound`] when the
    /// entry or the folder is not in the tree, and
    /// [`Error::AlreadyExists`] when the move would land on a taken path.
    /// Moving where the entry already is changes nothing.
    pub async fn move_to(&mut self, path: &VaultPath, folder: &VaultPath) -> Result<VaultPath> {
        let moves = self.move_moves(path, folder).await?;
        let kind = self.index.kind(path);
        let pair = matches!(kind, Some(NodeKind::Folder)) || self.goes_with_folder(path);
        for (from, to) in &moves {
            self.move_entry(from, to).await?;
        }
        Ok(match moves.last() {
            // A folder note's new path is inside the folder it moved into.
            Some((_, to)) if pair && kind == Some(NodeKind::Note) => to.join(&format!(
                "{}{}",
                to.name(),
                self.types.extension(path).unwrap_or_default()
            ))?,
            Some((_, to)) => to.clone(),
            None => path.clone(),
        })
    }

    /// The move [`Vault::move_to`] would make, with the same validation and
    /// errors (issue #67). Empty when the move changes nothing.
    pub async fn move_moves(
        &self,
        path: &VaultPath,
        folder: &VaultPath,
    ) -> Result<Vec<(VaultPath, VaultPath)>> {
        if path.is_root() {
            return Err(Error::InvalidPath(path.to_string()));
        }
        let kind = match self.index.kind(path) {
            Some(kind) => kind,
            None => return Err(Error::NotFound(path.clone())),
        };
        if !self.is_folder(folder) {
            return Err(Error::NotFound(folder.clone()));
        }
        // A folder and its folder note (ADR-0022) move together, whichever
        // of the two is moved: the pair never splits.
        let pair = matches!(kind, NodeKind::Folder) || self.goes_with_folder(path);
        let moved = if pair && kind == NodeKind::Note {
            path.parent().unwrap_or(VaultPath::ROOT)
        } else {
            path.clone()
        };
        if pair && folder.starts_with(&moved) {
            return Err(Error::InvalidPath(moved.to_string()));
        }
        let target = folder.join(moved.name())?;
        if target == moved {
            return Ok(Vec::new());
        }
        // With a clone of a folder around it, the folder would be in itself.
        self.check_not_inside_itself(&moved, folder)?;
        if self.storage.stat(&target).await?.is_some() {
            return Err(Error::AlreadyExists(target));
        }
        Ok(vec![(moved, target)])
    }

    /// The link rewrites [`Vault::rename`] would make (issue #67): planned,
    /// not applied — see [`Vault::apply_link_rewrites`]. Empty when the
    /// rename changes nothing or breaks no link.
    pub async fn rename_rewrites(&self, path: &VaultPath, name: &str) -> Result<Vec<LinkRewrite>> {
        let moves = self.rename_moves(path, name).await?;
        self.planned_rewrites(&moves).await
    }

    /// The link rewrites [`Vault::move_to`] would make (issue #67): planned,
    /// not applied — see [`Vault::apply_link_rewrites`]. Empty when the move
    /// changes nothing or breaks no link.
    pub async fn move_rewrites(
        &self,
        path: &VaultPath,
        folder: &VaultPath,
    ) -> Result<Vec<LinkRewrite>> {
        let moves = self.move_moves(path, folder).await?;
        self.planned_rewrites(&moves).await
    }

    /// Every link rewrite the operation with these moves would make.
    pub(super) async fn planned_rewrites(
        &self,
        moves: &[(VaultPath, VaultPath)],
    ) -> Result<Vec<LinkRewrite>> {
        if moves.is_empty() {
            return Ok(Vec::new());
        }
        let after = self.planned_index(moves);
        self.rewrites_for(moves, &after, |_, _, _| true).await
    }

    /// The link rewrites the operation with these moves would make: for
    /// every note's every link that resolves now, the change from its old
    /// target to the target that still points at the same note after the
    /// moves — only when the old target would no longer resolve. The
    /// `after` index is a storage-less `Vault<()>` built from `self`'s
    /// index with every key remapped through the moves (issue #67). `wanted`
    /// tells which links count, by their note, themselves and what they
    /// point at now.
    pub(super) async fn rewrites_for(
        &self,
        moves: &[(VaultPath, VaultPath)],
        after: &Vault<()>,
        wanted: impl Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Result<Vec<LinkRewrite>> {
        // The index says which notes to read: most have no link the moves
        // break.
        let broken: Vec<(&VaultPath, Vec<LinkRewrite>)> = self
            .index
            .notes()
            .iter()
            .map(|(source, note)| {
                (
                    source,
                    self.broken_links(source, note, moves, after, &wanted),
                )
            })
            .filter(|(_, broken)| !broken.is_empty())
            .collect();
        let mut rewrites = Vec::new();
        for broken in broken.chunks(READS) {
            let notes = join_all(broken.iter().map(|(source, _)| self.read_stored(source))).await;
            for ((source, broken), stored) in broken.iter().zip(notes) {
                // A note that cannot be read does not stop the rename:
                // applying its rewrites reports it.
                match stored.map(|stored| self.note_index(source, &stored)) {
                    Ok(Cow::Owned(note)) => {
                        rewrites.extend(self.broken_links(source, &note, moves, after, &wanted));
                    }
                    _ => rewrites.extend_from_slice(broken),
                }
            }
        }
        for (source, sheet) in self.index.sheets() {
            let broken = self.broken_sheet_links(source, sheet, moves, after, &wanted);
            if broken.is_empty() {
                continue;
            }
            match self.changed_sheet(source).await {
                Some(sheet) => {
                    rewrites.extend(self.broken_sheet_links(source, &sheet, moves, after, &wanted));
                }
                None => rewrites.extend(broken),
            }
        }
        Ok(rewrites)
    }

    /// What `stored`, the note at `path`, says: as the index has it, unless the
    /// file changed since.
    pub(super) fn note_index(&self, path: &VaultPath, stored: &StoredNote) -> Cow<'_, NoteIndex> {
        match self.index.notes().get(path) {
            Some(note) if self.index.hash(path) == Some(stored.hash) => Cow::Borrowed(note),
            _ => Cow::Owned(NoteIndex::read(path, &stored.text, &self.types)),
        }
    }

    /// The rewrites of the `wanted` links and `parents` of `note`, at
    /// `source`, that `moves` would break, given the index `after` them.
    pub(super) fn broken_links(
        &self,
        source: &VaultPath,
        note: &NoteIndex,
        moves: &[(VaultPath, VaultPath)],
        after: &Vault<()>,
        wanted: &dyn Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Vec<LinkRewrite> {
        let source_after = map_through_moves(moves, source);
        note.targets()
            .filter_map(|link| self.broken_link(source, &source_after, link, moves, after, wanted))
            .collect()
    }

    /// The rewrite of `link`, in the note or spreadsheet at `source`, when it
    /// is `wanted` and `moves` break it.
    pub(super) fn broken_link(
        &self,
        source: &VaultPath,
        source_after: &VaultPath,
        link: &Link,
        moves: &[(VaultPath, VaultPath)],
        after: &Vault<()>,
        wanted: &dyn Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Option<LinkRewrite> {
        if link.syntax == LinkSyntax::TypstPath {
            return self.broken_path(source, source_after, link, moves, wanted);
        }
        let old = self.follow(source, link)?;
        if !wanted(source, link, &old) {
            return None;
        }
        let mut old_after = map_through_moves(moves, &old);
        if matches!(link.syntax, LinkSyntax::Parent(_)) {
            old_after = after.place(old_after);
        }
        if after.follow(source_after, link).as_ref() == Some(&old_after)
            && !self.loses_name(link, &old, &old_after)
        {
            return None;
        }
        let new_target = if matches!(link.syntax, LinkSyntax::Parent(_)) {
            after.parent_target(source_after, &old_after)
        } else {
            let mut target = after.link_target_as(source_after, &old_after, link.syntax);
            if let Some((_, fragment)) = link.target.split_once('#') {
                target.push('#');
                target.push_str(fragment);
            }
            target
        };
        Some(LinkRewrite {
            note: source_after.clone(),
            range: link.range.clone(),
            old_target: link.target.clone(),
            new_target,
        })
    }

    /// The rewrite of `link`, a file that the Typst note at `source` names by
    /// path, when `moves` break it. Typst goes by the path alone, so no index
    /// is needed to tell where it points after them.
    pub(super) fn broken_path(
        &self,
        source: &VaultPath,
        source_after: &VaultPath,
        link: &Link,
        moves: &[(VaultPath, VaultPath)],
        wanted: &dyn Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Option<LinkRewrite> {
        let old = resolve_dependency(source, &link.target)?;
        let old_after = map_through_moves(moves, &old);
        if (source == source_after && old == old_after)
            || resolve_dependency(source_after, &link.target).as_ref() == Some(&old_after)
        {
            return None;
        }
        // The index does not list ignored files, which may well be there.
        let exists = matches!(self.index.kind(&old), Some(NodeKind::Note | NodeKind::File))
            || self.ignore.is_ignored(&old);
        (exists && wanted(source, link, &old)).then(|| LinkRewrite {
            note: source_after.clone(),
            range: link.range.clone(),
            old_target: link.target.clone(),
            new_target: path_like(&link.target, source_after, &old_after),
        })
    }

    /// Whether `link` has the name of `old` and not of `new`, its path after
    /// a move: it may still work, as an alias or in another case, but a note
    /// that gets the old name would take the link over.
    pub(super) fn loses_name(&self, link: &Link, old: &VaultPath, new: &VaultPath) -> bool {
        if old == new {
            return false;
        }
        let mut name = match link.syntax {
            LinkSyntax::Parent(_) => link.target.as_str(),
            _ => Target::parse(&link.target).path,
        };
        while let Some(rest) = ["/", "./", "../"].iter().find_map(|p| name.strip_prefix(p)) {
            name = rest;
        }
        let names = |path: &VaultPath| {
            let path = path.as_str();
            ends_with(path, name)
                || self
                    .types
                    .note_stem(path)
                    .is_some_and(|stem| ends_with(stem, name))
        };
        !name.is_empty() && names(old) && !names(new)
    }

    /// The index as it would be after `moves`: every indexed path remapped
    /// through the moves, in order, on a storage-less `Vault<()>` used only
    /// for link resolution and target styling (issue #67).
    pub(super) fn planned_index(&self, moves: &[(VaultPath, VaultPath)]) -> Vault<()> {
        let mut index = self.index.mapped(|path| map_through_moves(moves, path));
        // A plain note that gets a child moves into a folder made for it.
        for (_, to) in moves {
            if let Some(folder) = to.parent().filter(|folder| !folder.is_root()) {
                index.insert_folder(folder);
            }
        }
        Vault {
            storage: (),
            settings: self.settings.clone(),
            has_settings: self.has_settings,
            ignore: IgnoreRules::new(&self.settings.ignore),
            types: self.types.clone(),
            index,
            search_text: SearchText::default(),
            saved_text: 0,
            unsaved_text: 0,
            sweep: None,
            due: Due::Anywhere,
            watched: false,
            indexed: self.indexed,
            read_early: Mutex::default(),
            unreadable: BTreeMap::new(),
            told: Told::default(),
        }
    }

    /// Applies link rewrites (issue #67): each note's links are rewritten in
    /// place and written back, many notes at a time, and the index follows.
    /// Each note is replaced whole, as with any save, so stopping halfway
    /// leaves some notes with their old links and none damaged. Only the targets change, and a note is written only when it
    /// then reads as it should: every rewritten link points at its new target
    /// and every other link is as it was.
    ///
    /// Links that still have the old target afterwards are reported with
    /// [`Error::LinksNotUpdated`], once every other link is updated: their
    /// note could not be read or written, the link moved in it meanwhile, or
    /// its syntax cannot hold the new name (`[[a [b]]]`). One edited away
    /// meanwhile is skipped.
    pub async fn apply_link_rewrites(&mut self, rewrites: &[LinkRewrite]) -> Result<()> {
        let mut by_note: BTreeMap<&VaultPath, Vec<&LinkRewrite>> = BTreeMap::new();
        for rewrite in rewrites {
            by_note.entry(&rewrite.note).or_default().push(rewrite);
        }
        let (by_sheet, by_note): (Vec<_>, Vec<_>) = by_note
            .into_iter()
            .partition(|(path, _)| is_spreadsheet(path) && !self.types.is_note(path));
        let importers = self.importers();
        let (mut links, mut notes, mut cause) = (0, Vec::new(), None);
        // One at a time, as each is held whole.
        for (path, rewrites) in by_sheet {
            let (left, error) = self.rewrite_sheet(path, &rewrites).await;
            if let Some(error) = error {
                cause.get_or_insert_with(|| error.to_string());
            }
            if left > 0 {
                links += left;
                notes.push(path.clone());
            }
        }
        for by_note in by_note.chunks(READS) {
            let done = join_all(
                by_note
                    .iter()
                    .map(|(note, rewrites)| self.rewrite_note(note, rewrites, &importers)),
            )
            .await;
            for ((path, rewrites), done) in by_note.iter().zip(done) {
                let left = match done {
                    Ok((left, written)) => {
                        if let Some((hash, note)) = written {
                            let content = Content {
                                hash: Some(hash),
                                version: None,
                            };
                            let document_type = self.types.document_type(path).cloned();
                            self.index.insert_file(
                                (*path).clone(),
                                document_type,
                                content,
                                Some(note),
                            );
                        }
                        left
                    }
                    Err(error) => {
                        cause.get_or_insert_with(|| error.to_string());
                        rewrites.len()
                    }
                };
                if left > 0 {
                    links += left;
                    notes.push((*path).clone());
                }
            }
        }
        if links > 0 {
            return Err(Error::LinksNotUpdated {
                links,
                notes,
                cause,
            });
        }
        Ok(())
    }

    /// Applies `rewrites` to the note at `path` in storage. Returns how many
    /// of its links still have an old target and, when the note was written,
    /// the hash of its new text and what it says, for the index.
    pub(super) async fn rewrite_note(
        &self,
        path: &VaultPath,
        rewrites: &[&LinkRewrite],
        importers: &Importers,
    ) -> Result<(usize, Option<(u64, NoteIndex)>)> {
        let stored = self.read_stored(path).await?;
        let mut note = self.note_index(path, &stored);
        let StoredNote {
            mut text, marked, ..
        } = stored;
        // Links by reference share one target, and so one rewrite. The last
        // goes first, so the ranges before it stay right.
        let current: BTreeMap<usize, &LinkRewrite> = rewrites
            .iter()
            .filter(|rewrite| {
                note.targets()
                    .any(|link| link.range == rewrite.range && link.target == rewrite.old_target)
            })
            .map(|rewrite| (rewrite.range.start, *rewrite))
            .collect();
        let current: Vec<&LinkRewrite> = current.into_values().rev().collect();
        // The links whose rewrite is done, by their place among the links,
        // which stays the same.
        let mut done = vec![false; note.targets().count()];
        let mut applied = Vec::new();
        // All at once, or, when that does not read back, by halves: the note is
        // read again for each, and it may have thousands of links.
        let mut tries = vec![current.as_slice()];
        while let Some(rewrites) = tries.pop() {
            let Some(rewritten) = self.rewritten(path, &text, &note, rewrites, importers) else {
                if rewrites.len() > 1 {
                    tries.extend(rewrites.chunks(rewrites.len().div_ceil(2)).rev());
                }
                continue;
            };
            for (done, link) in done.iter_mut().zip(note.targets()) {
                *done |= rewrites.iter().any(|rewrite| rewrite.range == link.range);
            }
            applied.extend(rewrites.iter().map(|rewrite| rewrite.range.clone()));
            (text, note) = (rewritten.0, Cow::Owned(rewritten.1));
        }
        // A link may have an old target and not be one of those to update, as
        // when it was ambiguous: no more are left than rewrites are.
        let mut unapplied: Vec<&str> = rewrites
            .iter()
            .filter(|rewrite| {
                rewrite.new_target != rewrite.old_target && !applied.contains(&rewrite.range)
            })
            .map(|rewrite| rewrite.old_target.as_str())
            .collect();
        let mut left = 0;
        for (link, _) in note.targets().zip(&done).filter(|(_, done)| !**done) {
            if let Some(at) = unapplied.iter().position(|old| *old == link.target) {
                unapplied.swap_remove(at);
                left += 1;
            }
        }
        if !done.contains(&true) {
            return Ok((left, None));
        }
        let bytes = bytes_of(&text, marked);
        self.storage.write(path, &bytes).await?;
        let written = (content_hash(&bytes), note.into_owned());
        Ok((left, Some(written)))
    }

    /// Moves the file or folder at `from` to `to` in storage and in the
    /// index. The settings of folders that name it do so where it is then.
    pub(super) async fn move_entry(&mut self, from: &VaultPath, to: &VaultPath) -> Result<()> {
        // First: a failure then leaves all as it was.
        let written = self.follow_in_folders(from, Some(to)).await?;
        if let Err(error) = self.storage.rename(from, to).await {
            return Err(self.restored(written, error).await);
        }
        let mut moved = Vec::new();
        for entry in self.index.inside(from) {
            let rest = &entry.as_str()[from.as_str().len()..];
            let moved_to = VaultPath::new(&format!("{to}{rest}"))?;
            self.index.rename(&entry, moved_to.clone());
            // A moved note's own relative dependencies are textually the same
            // but resolve elsewhere now, so re-resolve them from the new
            // location. Only Typst notes have any.
            if self.index.kind(&moved_to) == Some(NodeKind::Note)
                && self.header_format(&moved_to) == HeaderFormat::Typst
            {
                moved.push(moved_to);
            }
        }
        for notes in moved.chunks(READS) {
            let read = join_all(notes.iter().map(|note| self.storage.read(note))).await;
            for (note, bytes) in notes.iter().zip(read) {
                // It is moved all the same. The next sweep tries one that could
                // not be read again.
                if let Ok(Some(bytes)) = bytes {
                    let text = text_of(&bytes);
                    let dependencies = NoteIndex::read(note, &text, &self.types).dependencies;
                    self.index.set_dependencies(note, dependencies);
                }
            }
        }
        Ok(())
    }
}

impl<S> Vault<S> {
    /// `text`, which says `note`, after `rewrites`, which are ordered from the
    /// last to the first, and what it says then. `None` when some link would
    /// not read as it should.
    pub(super) fn rewritten(
        &self,
        path: &VaultPath,
        text: &str,
        note: &NoteIndex,
        rewrites: &[&LinkRewrite],
        importers: &Importers,
    ) -> Option<(String, NoteIndex)> {
        let written = text;
        let mut text = text.to_owned();
        for rewrite in rewrites {
            let link = note.targets().find(|link| link.range == rewrite.range)?;
            // It would end, or open, the Typst comment around the properties.
            if matches!(link.syntax, LinkSyntax::Property(_) | LinkSyntax::Parent(_))
                && self.header_format(path) == HeaderFormat::Typst
                && ["/*", "*/"]
                    .iter()
                    .any(|found| rewrite.new_target.contains(found))
            {
                return None;
            }
            let new = match link.syntax {
                LinkSyntax::Typst | LinkSyntax::TypstPath => escape_target(&rewrite.new_target),
                // Not in a note.
                LinkSyntax::Hyperlink | LinkSyntax::CellWikilink => return None,
                LinkSyntax::Markdown => percent_encode(&rewrite.new_target),
                LinkSyntax::Wikilink => rewrite.new_target.clone(),
                LinkSyntax::ElementWikilink | LinkSyntax::ElementFile => {
                    escape(&rewrite.new_target)
                }
                LinkSyntax::ElementPath => escape(&percent_encode(&rewrite.new_target)),
                LinkSyntax::Html => {
                    let quote = written[..rewrite.range.start].chars().next_back();
                    let quote = quote.filter(|quote| matches!(quote, '"' | '\''));
                    address(&rewrite.new_target, &written[rewrite.range.clone()], quote)
                }
                LinkSyntax::Property(quote) => quote.escape(&rewrite.new_target),
                LinkSyntax::Parent(quote) => {
                    let target = &rewrite.new_target;
                    // No target tells a folder from a note beside it with its
                    // name.
                    self.resolve_parent(path, target)?;
                    quote.escape_value(target)
                }
            };
            if link.syntax == LinkSyntax::TypstPath
                && let Some(name) = module_name_to_keep(
                    written,
                    &rewrite.range,
                    (&rewrite.old_target, &rewrite.new_target),
                    |name| self.shares_name(path, name, importers),
                )
            {
                // After the closing quote.
                text.insert_str(rewrite.range.end + 1, &format!(" as {name}"));
            }
            text.replace_range(rewrite.range.clone(), &new);
        }
        let after = NoteIndex::read(path, &text, &self.types);
        let as_expected = after.links.len() == note.links.len()
            && after.paths.len() == note.paths.len()
            && after.parents.len() == note.parents.len()
            && note.targets().zip(after.targets()).all(|(before, after)| {
                let rewrite = rewrites
                    .iter()
                    .find(|rewrite| rewrite.range == before.range);
                // A parent may get the quotes it needs now.
                let same_syntax =
                    after.syntax == before.syntax || matches!(before.syntax, LinkSyntax::Parent(_));
                same_syntax
                    && after.target
                        == *rewrite.map_or(&before.target, |rewrite| &rewrite.new_target)
            });
        as_expected.then_some((text, after))
    }

    /// The notes that import, include or embed each file, by the file's name:
    /// a move leaves some of their paths behind until they are rewritten.
    pub(super) fn importers(&self) -> Importers {
        let mut importers = Importers::new();
        for (note, index) in self.index.notes() {
            for file in &index.dependencies {
                let notes = importers.entry(file.name().to_owned()).or_default();
                notes.push(note.clone());
            }
        }
        importers
    }

    /// Whether a note that imports the one at `path`, or imports one that
    /// does, has `name` in its text: what a note imports is also its own to
    /// give to others.
    pub(super) fn shares_name(&self, path: &VaultPath, name: &str, importers: &Importers) -> bool {
        let mut seen = BTreeSet::from([path]);
        let mut queue = vec![path];
        while let Some(file) = queue.pop() {
            for note in importers.get(file.name()).into_iter().flatten() {
                if !seen.insert(note) {
                    continue;
                }
                let text = self.index.notes().get(note).map(|note| &note.text);
                // One whose text the index has no room for may well have it.
                if text.is_some_and(|text| text.as_ref().is_none_or(|text| text.contains(name))) {
                    return true;
                }
                queue.push(note);
            }
        }
        false
    }
}

/// `path` as it is after `moves`: a path equal to a move's `from`, or inside
/// it, gets that prefix replaced by `to`, the moves applied in order
/// (issue #67).
pub(super) fn map_through_moves(moves: &[(VaultPath, VaultPath)], path: &VaultPath) -> VaultPath {
    let mut mapped = path.clone();
    for (from, to) in moves {
        if mapped == *from || mapped.starts_with(from) {
            let rest = &mapped.as_str()[from.as_str().len()..];
            if let Ok(moved) = VaultPath::new(&format!("{to}{rest}")) {
                mapped = moved;
            }
        }
    }
    mapped
}

/// See [`Vault::importers`].
pub(super) type Importers = HashMap<String, Vec<VaultPath>>;
