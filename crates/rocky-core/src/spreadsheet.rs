//! The links in spreadsheets, `.xlsx` and `.csv` files. They are no notes, but
//! their links count as backlinks and follow renames. A new target is written
//! into the file as it is: saving it as the editor does would lose what Rocky
//! cannot show, such as charts.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;
use std::sync::Arc;

use crate::VaultPath;
use crate::contain::contained;
use crate::links::Link;
use crate::template::{Problem, TemplateValues};

mod csv;
mod package;
mod xlsx;
mod xlsx_template;

pub(crate) use package::TOO_LARGE;

/// The largest file, spreadsheet or note, that is read for its links, which is
/// held whole.
pub(crate) const LARGEST_FILE: u64 = 64 * 1024 * 1024;

/// A cell with a link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SheetCell {
    /// The name of its sheet; a `.csv` file has none.
    pub sheet: Option<Arc<str>>,
    /// Its place there, `B4`, or that of all the cells with the link.
    pub cell: String,
}

/// A link in a spreadsheet, whose range is its place among the links there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SheetLink {
    pub link: Link,
    pub cells: Vec<SheetCell>,
}

/// What the index keeps of a spreadsheet.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct SheetLinks {
    pub links: Vec<SheetLink>,
    /// Why the links could not be read, to follow the file's name.
    pub unread: Option<&'static str>,
}

#[derive(Clone, Copy)]
enum Kind {
    Xlsx,
    Csv,
}

fn kind_of(path: &VaultPath) -> Option<Kind> {
    let (stem, extension) = path.name().rsplit_once('.')?;
    // What Excel puts beside a workbook that is open.
    if stem.is_empty() || stem.starts_with("~$") {
        return None;
    }
    if extension.eq_ignore_ascii_case("xlsx") {
        Some(Kind::Xlsx)
    } else if extension.eq_ignore_ascii_case("csv") {
        Some(Kind::Csv)
    } else {
        None
    }
}

/// Whether the file at `path` is one whose links are read.
pub(crate) fn is_spreadsheet(path: &VaultPath) -> bool {
    kind_of(path).is_some()
}

impl SheetLinks {
    /// What the file at `path`, a spreadsheet, says. One that cannot be read
    /// has no links, and the reason why.
    pub fn read(path: &VaultPath, bytes: &[u8]) -> Self {
        let read = match kind_of(path) {
            _ if bytes.len() as u64 > LARGEST_FILE => return Self::too_large(),
            // One just made, that its page has yet to write.
            _ if bytes.is_empty() => Ok(Vec::new()),
            Some(Kind::Xlsx) => contained(|| xlsx::links(bytes)).unwrap_or(Err(package::DAMAGED)),
            Some(Kind::Csv) => contained(|| csv::links(bytes)).unwrap_or(Err(package::DAMAGED)),
            None => Ok(Vec::new()),
        };
        match read {
            Ok(links) => Self {
                links,
                unread: None,
            },
            Err(reason) => Self::unread(reason),
        }
    }

    /// A file with too much in it to read.
    pub fn too_large() -> Self {
        Self::unread(package::TOO_LARGE)
    }

    /// A file that storage does not give.
    pub fn refused() -> Self {
        Self::unread("could not be opened")
    }

    fn unread(reason: &'static str) -> Self {
        Self {
            links: Vec::new(),
            unread: Some(reason),
        }
    }
}

/// A spreadsheet with other link targets.
pub(crate) struct Rewritten {
    pub bytes: Vec<u8>,
    pub links: SheetLinks,
    /// The targets that stay, as the new one cannot stand in such a link.
    pub kept: BTreeSet<String>,
}

/// The spreadsheet at `path`, which holds `bytes` and has the links `before`,
/// with those to each of `targets`, a key, leading to its value. Fails, saying
/// why, unless it then reads as it should, every other link as it was.
pub(crate) fn rewrite(
    path: &VaultPath,
    bytes: &[u8],
    before: &SheetLinks,
    targets: &BTreeMap<&str, &str>,
) -> Result<Rewritten, &'static str> {
    let (written, kept) = match kind_of(path) {
        Some(Kind::Xlsx) => xlsx::rewrite(bytes, targets)?,
        Some(Kind::Csv) => csv::rewrite(bytes, targets)?,
        None => return Err(package::DAMAGED),
    };
    let after = SheetLinks::read(path, &written);
    let as_expected = after.unread.is_none()
        && after.links.len() == before.links.len()
        && before.links.iter().zip(&after.links).all(|(old, new)| {
            let target = old.link.target.as_str();
            new.cells == old.cells
                && match targets.get(target).filter(|_| !kept.contains(target)) {
                    Some(to) => new.link.target == **to,
                    None => new.link.target == target,
                }
        });
    if as_expected {
        Ok(Rewritten {
            bytes: written,
            links: after,
            kept,
        })
    } else {
        Err("would not have the right links with the new name in them")
    }
}

/// The spreadsheet at `path`, a template which holds `bytes`, with the marks in
/// its cells filled in.
pub(crate) fn fill(
    path: &VaultPath,
    bytes: &[u8],
    values: &TemplateValues,
) -> Result<Vec<u8>, Problem> {
    let filled = match kind_of(path) {
        _ if bytes.is_empty() => Ok(None),
        Some(Kind::Xlsx) => contained(|| xlsx_template::fill(bytes, values))
            .unwrap_or_else(|| Err(unreadable(package::DAMAGED))),
        Some(Kind::Csv) => csv::fill(bytes, values),
        None => Ok(None),
    };
    Ok(filled?.unwrap_or_else(|| bytes.to_vec()))
}

fn unreadable(reason: package::Reason) -> Problem {
    Problem::whole(format!("it {reason}"))
}

/// A file with new targets, and the old ones that stay.
type Changed = (Vec<u8>, BTreeSet<String>);

/// `text` with each of `edits`, by where it starts, made. There may be one for
/// every row of a sheet, so what follows is not moved for each.
fn edited(text: &str, edits: &BTreeMap<usize, (Range<usize>, String)>) -> Option<String> {
    let mut written = String::with_capacity(text.len());
    let mut from = 0;
    for (place, new) in edits.values() {
        written.push_str(text.get(from..place.start)?);
        written.push_str(new);
        from = place.end;
    }
    written.push_str(text.get(from..)?);
    Some(written)
}
