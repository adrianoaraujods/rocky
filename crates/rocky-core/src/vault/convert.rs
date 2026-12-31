//! Converting an Obsidian drawing to an `.excalidraw` file (ADR-0038).
//!
//! The original goes to the trash last, once the new file and the links to it
//! are written. Whatever is written before that leaves links that work, so
//! stopping at any point, as when the app is closed, costs nothing: while both
//! files are there, a name that fits both means the new one
//! ([`Vault::one_drawing`]).

use super::*;

/// What converting a drawing would do ([`Vault::drawing_conversion`]).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct DrawingConversion {
    /// The `.excalidraw` file it makes.
    pub path: VaultPath,
    /// The links it updates, those in the new drawing included.
    pub rewrites: Vec<LinkRewrite>,
    /// The links to a part of the drawing, which Rocky cannot show. They go on
    /// leading to the drawing.
    pub parts: Vec<PartLink>,
}

/// A link to a part of a drawing, such as `Plan#^frame=a1`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct PartLink {
    /// The note or spreadsheet with the link.
    pub note: VaultPath,
    pub target: String,
}

/// The `.excalidraw` file beside the Markdown note at `path` that it converts
/// to: `Plan.excalidraw` for `Plan.md` and for `Plan.excalidraw.md`.
pub(super) fn converted_path(path: &VaultPath) -> Option<VaultPath> {
    let stem = path.name().strip_suffix(".md")?;
    let stem = stem
        .strip_suffix(".excalidraw")
        .filter(|stem| !stem.is_empty())
        .unwrap_or(stem);
    let folder = path.parent().unwrap_or(VaultPath::ROOT);
    folder.join(&format!("{stem}.excalidraw")).ok()
}

/// A conversion that was checked, with nothing written yet.
struct Prepared {
    to: VaultPath,
    moves: [(VaultPath, VaultPath); 1],
    /// The index as it will be.
    after: Vault<()>,
    /// The new file's text, with its links to the drawing itself updated.
    text: String,
    /// Those links.
    own: Vec<LinkRewrite>,
    /// The new file is there, from a conversion that was stopped.
    written: bool,
}

/// What to put back when a conversion fails.
#[derive(Default)]
struct Undo {
    /// The files with links, as they were.
    files: Vec<(VaultPath, Vec<u8>)>,
    /// Whether the new file was made.
    made: bool,
}

impl<S: Storage> Vault<S> {
    /// What converting the Obsidian drawing at `path` to `drawing`, the text of
    /// an `.excalidraw` file, would do. Fails as [`Vault::convert_drawing`]
    /// does.
    pub async fn drawing_conversion(
        &self,
        path: &VaultPath,
        drawing: &str,
    ) -> Result<DrawingConversion> {
        let prepared = self.prepare_conversion(path, drawing).await?;
        let Prepared {
            to, moves, after, ..
        } = &prepared;
        let mut rewrites = self
            .rewrites_for(moves, after, |source, _, _| source != path)
            .await?;
        rewrites.extend_from_slice(&prepared.own);
        let new = NoteIndex::read(to, drawing, &self.types);
        let notes = self.index.notes().iter();
        // A conversion that was stopped may have made the new file already.
        let notes = notes.filter(|(source, _)| *source != path && *source != to);
        let links = notes
            .chain([(path, &new)])
            .flat_map(|(source, note)| note.targets().map(move |link| (source, link)));
        let sheets = self.index.sheets().iter();
        let cells = sheets
            .flat_map(|(source, sheet)| sheet.links.iter().map(move |one| (source, &one.link)));
        let mut parts: Vec<PartLink> = links
            .chain(cells)
            .filter(|(source, link)| {
                !matches!(link.syntax, LinkSyntax::Parent(_) | LinkSyntax::TypstPath)
                    && Target::parse(&link.target)
                        .heading
                        .is_some_and(|part| !part.is_empty())
                    && self
                        .follow(source, link)
                        .is_some_and(|found| found == *path || found == *to)
            })
            .map(|(source, link)| PartLink {
                note: source.clone(),
                target: link.target.clone(),
            })
            .collect();
        parts.dedup();
        Ok(DrawingConversion {
            path: prepared.to,
            rewrites,
            parts,
        })
    }

    /// Converts the Obsidian drawing at `path` to `drawing`, the text of an
    /// `.excalidraw` file beside it, and returns the new file's path. The links
    /// to it are updated, and the original goes to the trash. `hash` is the
    /// original's [`Vault::content_hash`] from before `drawing` was made of it.
    ///
    /// Fails with [`Error::NotANote`] for anything else than an Obsidian
    /// drawing, [`Error::AlreadyExists`] when the new file's place is taken,
    /// and [`Error::DuplicateName`] when the settings block its name. When a
    /// step fails, or the original changed meanwhile, what was written before it
    /// is undone and the original stays.
    pub async fn convert_drawing(
        &mut self,
        path: &VaultPath,
        hash: &str,
        drawing: &str,
    ) -> Result<VaultPath> {
        let prepared = self.prepare_conversion(path, drawing).await?;
        self.check_unchanged(path, hash).await?;
        let mut undo = Undo::default();
        let done = self.convert(path, hash, &prepared, &mut undo).await;
        let Err(error) = done else {
            return Ok(prepared.to);
        };
        let undone = self.undo_conversion(&prepared.to, prepared.text.as_bytes(), undo);
        match undone.await {
            Ok(()) => Err(error),
            Err(left) => Err(Error::Storage(format!("{error}; {left}"))),
        }
    }

    async fn prepare_conversion(&self, path: &VaultPath, drawing: &str) -> Result<Prepared> {
        let stored = self.read_stored(path).await?;
        if self.note_index(path, &stored).drawing != Some(DrawingKind::Obsidian) {
            return Err(Error::NotANote(path.clone()));
        }
        let to = converted_path(path).ok_or_else(|| Error::NotANote(path.clone()))?;
        if self.types.document_type(&to) != Some(&DocumentType::drawing()) {
            return Err(Error::UnknownNoteType(DocumentType::drawing().to_string()));
        }
        if self.ignore.is_ignored(&to) {
            return Err(Error::Storage(format!(
                "this vault's settings ignore \"{to}\""
            )));
        }
        let new = NoteIndex::read(&to, drawing, &self.types);
        if new.drawing != Some(DrawingKind::Excalidraw) {
            return Err(Error::Storage("the new drawing cannot be read".into()));
        }
        let moves = [(path.clone(), to.clone())];
        let mut after = self.planned_index(&moves);
        after.index_file(&to, drawing.as_bytes());

        // It is where the original is, so its links mean what they mean there.
        let mut own = self.broken_links(path, &new, &moves, &after, &|_, _, _| true);
        own.sort_by_key(|rewrite| std::cmp::Reverse(rewrite.range.start));
        let rewrites: Vec<&LinkRewrite> = own.iter().collect();
        let Some((text, _)) = after.rewritten(&to, drawing, &new, &rewrites, &Importers::new())
        else {
            return Err(Error::LinksNotUpdated {
                links: own.len(),
                notes: vec![to],
                cause: None,
            });
        };

        let written = match self.storage.stat(&to).await? {
            None => false,
            Some(_) if self.storage.read(&to).await?.as_deref() == Some(text.as_bytes()) => true,
            Some(_) => return Err(Error::AlreadyExists(to)),
        };
        if !written {
            let name = self.types.note_name(&to).unwrap_or(to.name());
            self.check_unique(name, Some(path))?;
        }
        Ok(Prepared {
            to,
            moves,
            after,
            text,
            own,
            written,
        })
    }

    /// The steps of a conversion, noting in `undo` what each is about to change.
    async fn convert(
        &mut self,
        path: &VaultPath,
        hash: &str,
        prepared: &Prepared,
        undo: &mut Undo,
    ) -> Result<()> {
        let Prepared {
            to, moves, after, ..
        } = prepared;
        // The new name may be that of another note, whose links then need more
        // than it. Those work before the new file is there too.
        let others = self
            .rewrites_for(moves, after, |source, _, old| source != path && old != path)
            .await?;
        self.rewrite_undoably(&others, undo).await?;
        let links = self
            .rewrites_for(moves, after, |source, _, old| source != path && old == path)
            .await?;

        let bytes = prepared.text.as_bytes();
        if !prepared.written {
            if self.storage.stat(to).await?.is_some() {
                return Err(Error::AlreadyExists(to.clone()));
            }
            undo.made = true;
            self.storage.write(to, bytes).await?;
        }
        self.check_written(to, bytes).await?;
        self.index_file(to, bytes);

        self.rewrite_undoably(&links, undo).await?;

        undo.files
            .extend(self.follow_in_folders(path, Some(to)).await?);

        self.check_written(to, bytes).await?;
        self.check_unchanged(path, hash).await?;
        if let Err(error) = self.storage.trash(path).await {
            // It may be in the trash all the same, without a record of where it
            // was. Its place there says that too (`trash::list`).
            if !matches!(self.storage.stat(path).await, Ok(None)) {
                return Err(error);
            }
        }
        self.index.remove(path);
        Ok(())
    }

    async fn check_unchanged(&self, path: &VaultPath, hash: &str) -> Result<()> {
        if self.content_hash(path).await?.as_deref() == Some(hash) {
            return Ok(());
        }
        Err(Error::Storage(format!("\"{path}\" changed meanwhile")))
    }

    async fn check_written(&self, path: &VaultPath, bytes: &[u8]) -> Result<()> {
        if self.storage.read(path).await?.as_deref() == Some(bytes) {
            return Ok(());
        }
        Err(Error::Storage(format!("\"{path}\" was not saved whole")))
    }

    /// [`Vault::apply_link_rewrites`], with the files kept in `undo` first.
    async fn rewrite_undoably(&mut self, rewrites: &[LinkRewrite], undo: &mut Undo) -> Result<()> {
        for LinkRewrite { note, .. } in rewrites {
            if undo.files.iter().any(|(path, _)| path == note) {
                continue;
            }
            if let Some(bytes) = self.storage.read(note).await? {
                undo.files.push((note.clone(), bytes));
            }
        }
        self.apply_link_rewrites(rewrites).await
    }

    /// Puts back what a conversion to `to`, which wrote `text` there, changed. A
    /// file that another program changed since is left alone, and so is the new
    /// drawing then, as links may lead to it: fails, saying so.
    async fn undo_conversion(
        &mut self,
        to: &VaultPath,
        text: &[u8],
        undo: Undo,
    ) -> Result<(), String> {
        let mut left = Vec::new();
        for (path, before) in undo.files {
            let now = self.storage.read(&path).await;
            let Ok(Some(now)) = now else {
                left.push(path.to_string());
                continue;
            };
            if now == before {
                continue;
            }
            let ours = self.index.hash(&path) == Some(content_hash(&now));
            if !ours || self.storage.write(&path, &before).await.is_err() {
                left.push(path.to_string());
                continue;
            }
            self.index_file(&path, &before);
        }
        if !undo.made {
            return match left.is_empty() {
                true => Ok(()),
                false => Err(format!("links stay updated in {}", left.join(", "))),
            };
        }
        if !left.is_empty() {
            return Err(format!(
                "\"{to}\" stays too, as links may lead to it in {}",
                left.join(", ")
            ));
        }
        let not_removed = |error| format!("\"{to}\" could not be removed again: {error}");
        if let Some(now) = self.storage.read(to).await.map_err(not_removed)? {
            // A write that failed may have left the start of the text.
            if !text.starts_with(&now) {
                self.index_file(to, &now);
                return Err(format!("\"{to}\" stays, as another program changed it"));
            }
            self.storage.delete(to).await.map_err(not_removed)?;
        }
        self.index.remove(to);
        Ok(())
    }
}
