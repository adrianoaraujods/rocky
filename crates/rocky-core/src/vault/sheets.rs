//! The links in spreadsheets: which cells link to a note, and following renames.

use super::*;

/// A cell of a spreadsheet that links to a note ([`Vault::sheet_backlinks`]).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct SheetBacklink {
    /// The spreadsheet.
    pub path: VaultPath,
    /// The name of the cell's sheet; `None` in a `.csv` file.
    pub sheet: Option<String>,
    /// Where it is in the sheet: `B4`, or `B4:C5` for a link that several
    /// cells share.
    pub cell: String,
}

/// A spreadsheet whose links could not be read
/// ([`Vault::unread_spreadsheets`]).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct UnreadSpreadsheet {
    pub path: VaultPath,
    /// Why, to follow its name: `is protected by a password`.
    pub reason: String,
}

/// How often a workbook that changes while its links are is started on again.
const TRIES: usize = 3;

impl<S: Storage> Vault<S> {
    /// The cells of spreadsheets that link to the note or file at `path`, by
    /// spreadsheet, in the order of the links there. Reads no files.
    pub fn sheet_backlinks(&self, path: &VaultPath) -> Vec<SheetBacklink> {
        let mut found = Vec::new();
        for (source, sheet) in self.index.sheets() {
            for link in &sheet.links {
                if source == path || self.follow(source, &link.link).as_ref() != Some(path) {
                    continue;
                }
                found.extend(link.cells.iter().map(|cell| SheetBacklink {
                    path: source.clone(),
                    sheet: cell.sheet.as_deref().map(str::to_owned),
                    cell: cell.cell.clone(),
                }));
            }
        }
        found
    }

    /// The spreadsheets whose links could not be read, sorted by path. A rename
    /// leaves them alone, so the links in them may lead nowhere after it.
    pub fn unread_spreadsheets(&self) -> Vec<UnreadSpreadsheet> {
        let sheets = self.index.sheets().iter();
        sheets
            .filter_map(|(path, sheet)| {
                Some(UnreadSpreadsheet {
                    path: path.clone(),
                    reason: sheet.unread?.to_owned(),
                })
            })
            .collect()
    }

    /// As [`broken_links`](Self::broken_links), for the spreadsheet at `source`.
    pub(super) fn broken_sheet_links(
        &self,
        source: &VaultPath,
        sheet: &SheetLinks,
        moves: &[(VaultPath, VaultPath)],
        after: &Vault<()>,
        wanted: &dyn Fn(&VaultPath, &Link, &VaultPath) -> bool,
    ) -> Vec<LinkRewrite> {
        let source_after = map_through_moves(moves, source);
        let links = sheet.links.iter().map(|link| &link.link);
        links
            .filter_map(|link| self.broken_link(source, &source_after, link, moves, after, wanted))
            .collect()
    }

    /// The links of the spreadsheet at `path`, if its file changed since the
    /// index read it. One that cannot be read now has none to rewrite.
    pub(super) async fn changed_sheet(&self, path: &VaultPath) -> Option<SheetLinks> {
        // Applying the rewrites tells what is wrong with it.
        let bytes = self.storage.read(path).await.ok()??;
        (self.index.hash(path) != Some(content_hash(&bytes)))
            .then(|| SheetLinks::read(path, &bytes))
    }

    /// Applies `rewrites` to the spreadsheet at `path`. Returns how many links
    /// still have an old target, and why. A target means the same in all of a
    /// spreadsheet, so the links are found by it, wherever they are by now. The
    /// file is replaced whole, or not at all, and never when it is no longer
    /// what the new one was made from.
    pub(super) async fn rewrite_sheet(
        &mut self,
        path: &VaultPath,
        rewrites: &[&LinkRewrite],
    ) -> (usize, Option<Error>) {
        for _ in 0..TRIES {
            match self.try_rewrite_sheet(path, rewrites).await {
                Ok(Some(done)) => return done,
                Ok(None) => {}
                Err(error) => return (rewrites.len(), Some(error)),
            }
        }
        let error = format!("\"{path}\" keeps changing");
        (rewrites.len(), Some(Error::Storage(error)))
    }

    /// `None` when the file changed meanwhile.
    async fn try_rewrite_sheet(
        &mut self,
        path: &VaultPath,
        rewrites: &[&LinkRewrite],
    ) -> Result<Option<(usize, Option<Error>)>> {
        let refused = |reason: &str| Error::Storage(format!("\"{path}\" {reason}"));
        let read = self.storage.read(path).await?;
        let original = read.ok_or_else(|| Error::NotFound(path.clone()))?;
        let before = SheetLinks::read(path, &original);
        if let Some(reason) = before.unread {
            return Err(refused(reason));
        }
        let targets: BTreeMap<&str, &str> = rewrites
            .iter()
            .map(|rewrite| (rewrite.old_target.as_str(), rewrite.new_target.as_str()))
            .filter(|(old, new)| {
                old != new && before.links.iter().any(|link| link.link.target == *old)
            })
            .collect();
        if targets.is_empty() {
            return Ok(Some((0, None)));
        }
        let (mut written, mut left, mut error) = (None, 0, None);
        match spreadsheet::rewrite(path, &original, &before, &targets) {
            Ok(done) => written = Some(done),
            // All at once, or, when that does not read back, those that do.
            Err(_) => {
                for (old, new) in &targets {
                    let (bytes, sheet) = match &written {
                        Some((bytes, sheet)) => (bytes, sheet),
                        None => (&original, &before),
                    };
                    let only = BTreeMap::from([(*old, *new)]);
                    match spreadsheet::rewrite(path, bytes, sheet, &only) {
                        Ok(done) => written = Some(done),
                        Err(reason) => {
                            let links = before.links.iter();
                            left += links.filter(|link| link.link.target == *old).count();
                            error.get_or_insert_with(|| refused(reason));
                        }
                    }
                }
            }
        }
        let Some((bytes, sheet)) = written else {
            return Ok(Some((left, error)));
        };
        if self.storage.read(path).await?.as_ref() != Some(&original) {
            return Ok(None);
        }
        self.storage.write(path, &bytes).await?;
        let content = Content {
            hash: Some(content_hash(&bytes)),
            version: None,
        };
        let document_type = self.types.document_type(path).cloned();
        self.index
            .insert_file(path.clone(), document_type, content, None);
        self.index.set_sheet(path.clone(), sheet);
        Ok(Some((left, error)))
    }
}
