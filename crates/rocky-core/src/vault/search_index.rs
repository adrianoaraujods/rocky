//! The text of the files, and searching it.

use super::*;

impl<S: Storage> Vault<S> {
    /// Searches every indexed note's content for `query`, case-insensitively
    /// (issue #71). Results are sorted by path and carry each matching line,
    /// with its one-based line number and original casing, as context. Other
    /// files are not searched, nor are hidden ones unless the workspace settings
    /// include them. An empty or whitespace-only query matches
    /// nothing. It goes through the text the index keeps, and reads only the
    /// notes that did not fit in it ([`Vault::set_text_budget`]).
    pub async fn search(&self, query: &str) -> Result<Vec<SearchResult>> {
        let query = query.trim().to_lowercase();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let found = |path: &VaultPath, text: &str| {
            let matches = search_note(text, &query);
            (!matches.is_empty()).then(|| SearchResult {
                path: path.clone(),
                matches,
            })
        };
        let mut kept = Vec::new();
        let mut unkept = Vec::new();
        for (path, note) in self.index.notes() {
            if !self.offers(path) {
                continue;
            }
            match &note.text {
                Some(text) => kept.push((path, text)),
                None if self.unreadable.contains_key(path) || note.is_too_large() => {}
                None => unkept.push(path),
            }
        }
        let mut results: Vec<SearchResult> = spread(&kept, |(path, text)| found(path, text))
            .into_iter()
            .flatten()
            .collect();
        for paths in unkept.chunks(READS) {
            let texts = join_all(paths.iter().map(|path| self.storage.read(path))).await;
            for (path, bytes) in paths.iter().zip(texts) {
                // One deleted a moment ago has nothing to find.
                if let Some(bytes) = bytes? {
                    let text = text_of(&bytes);
                    // The rest of a drawing is not text (ADR-0038).
                    let text = if self.header_format(path) == HeaderFormat::Drawing {
                        let note = NoteIndex::read(path, &text, &self.types);
                        Cow::Owned(note.text.unwrap_or_default().into_string())
                    } else {
                        text
                    };
                    results.extend(found(path, &text));
                }
            }
        }
        // Files whose plugin offered their text (issue #94), among the notes.
        for (path, document_type) in self.index.file_types() {
            let Some(document_type) = document_type else {
                continue;
            };
            if !self.offers(path) {
                continue;
            }
            let Some(pages) = self
                .index
                .hash(path)
                .and_then(|hash| self.search_text.pages(document_type.as_str(), hash))
            else {
                continue;
            };
            let matches = search_pages(pages, &query);
            if !matches.is_empty() {
                results.push(SearchResult {
                    path: path.clone(),
                    matches,
                });
            }
        }
        results.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(results)
    }

    /// Whether what finds files by name or text offers the one at `path`: a
    /// hidden file only when the workspace settings say so.
    pub(super) fn offers(&self, path: &VaultPath) -> bool {
        self.settings.include_hidden_in_search || !path.is_hidden()
    }

    /// Keeps at most `bytes` of note text in memory for search, dropping what
    /// is kept now; the next sweep keeps what fits. A search
    /// reads the notes that do not fit from storage, which is much slower.
    pub fn set_text_budget(&mut self, bytes: usize) {
        self.index.set_text_budget(bytes);
    }

    /// The indexed files of `document_type` whose text a plugin has yet to
    /// extract for search, or whose file changed since (issue #94): what the
    /// plugin has to read next. Empty while the plugin never offers text.
    pub fn pending_text(&self, document_type: &str) -> Vec<VaultPath> {
        self.index
            .file_types()
            .iter()
            .filter(|(_, found)| found.as_ref().is_some_and(|t| t.as_str() == document_type))
            // Files are hashed once their type has any text, so one without a
            // hash has none.
            .filter(|(path, _)| {
                self.index
                    .hash(path)
                    .is_none_or(|hash| self.search_text.pages(document_type, hash).is_none())
            })
            .map(|(path, _)| path.clone())
            .collect()
    }

    /// What tells the content the file at `path` has now from any other, for
    /// [`Vault::set_text`]. `None` for a path that is not in the index or that
    /// storage no longer holds.
    pub async fn content_hash(&self, path: &VaultPath) -> Result<Option<String>> {
        let bytes = self.read_file(path).await?;
        Ok(bytes.map(|bytes| hash_key(content_hash(&bytes))))
    }

    /// Keeps `pages` — the text of the file at `path`, one entry per page — in
    /// the index, so search finds the file by it (issue #94). The text stays
    /// valid while the file's content does.
    ///
    /// `hash` is the file's [`Vault::content_hash`] from before it was read to
    /// extract the text, which can take a while. When the index knows the file
    /// with another content, or it has another by now, the text is dropped and
    /// the file stays among [`Vault::pending_text`]: the sweep that finds the
    /// change reports it. `NotFound` for a path that is not
    /// an indexed non-note file: notes are searched as they are, and a file
    /// without a document type has no plugin to extract from it.
    pub async fn set_text(
        &mut self,
        path: &VaultPath,
        pages: Vec<String>,
        hash: &str,
    ) -> Result<()> {
        let document_type = match (self.index.kind(path), self.index.file_types().get(path)) {
            (Some(NodeKind::File), Some(Some(document_type))) => document_type.clone(),
            _ => return Err(Error::NotFound(path.clone())),
        };
        let extracted_from = hash;
        let is_same = |hash: u64| hash_key(hash) == extracted_from;
        let hash = match self.index.hash(path) {
            Some(hash) if is_same(hash) => hash,
            Some(_) => return Ok(()),
            None => {
                let bytes = self
                    .storage
                    .read(path)
                    .await?
                    .ok_or_else(|| Error::NotFound(path.clone()))?;
                let hash = content_hash(&bytes);
                if !is_same(hash) {
                    return Ok(());
                }
                let content = Content {
                    hash: Some(hash),
                    ..self.index.content(path)
                };
                self.index.set_content(path.clone(), content);
                hash
            }
        };
        let document_type = document_type.as_str();
        self.unsaved_text += pages.iter().map(String::len).sum::<usize>();
        self.search_text.set(document_type, hash, pages);
        // The text is one file, so saving it for each of a thousand PDFs would
        // write it a thousand times over. It is saved each time it has grown
        // by a part, and with the last file; what a crash loses in between is
        // extracted again.
        if self.unsaved_text * 4 >= self.saved_text || self.pending_text(document_type).is_empty() {
            self.save_search_text().await?;
        }
        Ok(())
    }

    /// Drops everything extracted for `document_type`, as its plugin turns
    /// the text off (issue #94): nothing of it stays in the index or on disk.
    pub async fn clear_text(&mut self, document_type: &str) -> Result<()> {
        if self.search_text.clear(document_type) {
            self.save_search_text().await?;
        }
        Ok(())
    }

    /// Writes the extracted text, without the text of files that changed or
    /// are gone since.
    pub(super) async fn save_search_text(&mut self) -> Result<()> {
        let live: BTreeSet<(String, String)> = self
            .index
            .file_types()
            .iter()
            .filter_map(|(path, document_type)| {
                let hash = self.index.hash(path)?;
                Some((document_type.as_ref()?.to_string(), hash_key(hash)))
            })
            .collect();
        self.search_text.retain(|document_type, hash| {
            live.contains(&(document_type.to_owned(), hash.to_owned()))
        });
        self.saved_text = self.search_text.save(&self.storage).await?;
        self.unsaved_text = 0;
        Ok(())
    }
}
