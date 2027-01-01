//! The links in a `.csv` file: cells that are `[[Ideas]]` and nothing else; and
//! its cells filled in, when it is a template.
//! Fields are told apart as the spreadsheet plugin does it
//! (`packages/spreadsheet-frame/src/csv.ts`); both run the cases in
//! `tests/support/csv-links.json`.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use memchr::memmem;

use super::package::{DAMAGED, Read};
use super::{Changed, SheetCell, SheetLink, edited, unreadable};
use crate::links::{Link, LinkSyntax};
use crate::markdown::wikilink;
use crate::template::{Problem, TemplateValues, line_number};

const NOT_TEXT: &str = "is not in UTF-8";
const MARK: &[u8] = "\u{feff}".as_bytes();

struct Field {
    /// The field as written, quotes and all.
    range: Range<usize>,
    row: usize,
    column: usize,
}

struct Found {
    link: SheetLink,
    field: Range<usize>,
    /// What the field says, and where the target is in that.
    value: String,
    target: Range<usize>,
}

pub(super) fn links(bytes: &[u8]) -> Read<Vec<SheetLink>> {
    let Some(text) = text_of(bytes)? else {
        return Ok(Vec::new());
    };
    let found = find(text, separator_of(text));
    Ok(found.into_iter().map(|found| found.link).collect())
}

/// The file with the links to each of `targets`, a key, leading to its value.
pub(super) fn rewrite(bytes: &[u8], targets: &BTreeMap<&str, &str>) -> Read<Changed> {
    let mut kept = BTreeSet::new();
    let Some(text) = text_of(bytes)? else {
        return Ok((bytes.to_vec(), kept));
    };
    let separator = separator_of(text);
    let mut values = Vec::new();
    for found in find(text, separator) {
        let target = found.link.link.target;
        let Some(new) = targets.get(target.as_str()) else {
            continue;
        };
        let mut value = found.value;
        value.replace_range(found.target, new);
        // A `#` in the name of a file would start a heading.
        let heading = |target: &str| target.find('#').map(|at| target[at..].to_owned());
        let reads = link_in(&value).is_some_and(|(_, target)| target == **new);
        if !reads || heading(new) != heading(&target) {
            kept.insert(target);
            continue;
        }
        values.push((found.field, value));
    }
    let written = with_values(text, separator, &values)?;
    let mark = bytes.get(..bytes.len() - text.len()).ok_or(DAMAGED)?;
    Ok(([mark, written.as_bytes()].concat(), kept))
}

/// `text` with other values for some of its fields. They are told apart as
/// before.
fn with_values(text: &str, separator: u8, values: &[(Range<usize>, String)]) -> Read<String> {
    let with_quotes_for = |marks: &[char]| {
        let mut edits = BTreeMap::new();
        for (field, value) in values {
            // A field keeps its quotes, and gets them when it needs them now.
            let quoted = text.get(field.clone())?.starts_with('"')
                || value.contains(['"', '\n', '\r'])
                || value.contains(marks);
            let written = match quoted {
                true => format!("\"{}\"", value.replace('"', "\"\"")),
                false => value.clone(),
            };
            edits.insert(field.start, (field.clone(), written));
        }
        edited(text, &edits)
    };
    let mut written = with_quotes_for(&[char::from(separator)]).ok_or(DAMAGED)?;
    // A value may have what other files separate their fields with.
    if separator_of(&written) != separator {
        written = with_quotes_for(&[',', ';', '\t']).ok_or(DAMAGED)?;
    }
    if separator_of(&written) != separator {
        return Err("would be read another way with the new text in it");
    }
    Ok(written)
}

/// The file with the marks in its fields filled in; `None` when it has none.
pub(super) fn fill(bytes: &[u8], values: &TemplateValues) -> Result<Option<Vec<u8>>, Problem> {
    let has = |braces: &[u8]| memmem::find(bytes, braces).is_some();
    if has(b"{\0{\0") || has(b"\0{\0{") {
        return Err(unreadable(NOT_TEXT));
    }
    if !has(b"{{") {
        return Ok(None);
    }
    let text = bytes.strip_prefix(MARK).unwrap_or(bytes);
    let text = std::str::from_utf8(text).map_err(|_| unreadable(NOT_TEXT))?;
    let separator = separator_of(text);
    let mut filled = Vec::new();
    let mut problem = None;
    scan(text, separator, |field| {
        let source = text.get(field.range.clone()).unwrap_or_default();
        if problem.is_some() || !source.contains("{{") {
            return;
        }
        match values.fill(&read_field(source)) {
            Ok(Some(value)) => filled.push((field.range, value)),
            Ok(None) => {}
            Err(found) => {
                let line = line_number(text, field.range.start);
                let cell = format!("{}{}", letters(field.column), field.row + 1);
                problem = Some(found.within(format!("line {line}, cell {cell}")));
            }
        }
    });
    if let Some(problem) = problem {
        return Err(problem);
    }
    let written = with_values(text, separator, &filled).map_err(unreadable)?;
    let mark = &bytes[..bytes.len() - text.len()];
    Ok(Some([mark, written.as_bytes()].concat()))
}

/// The text of the file, without a byte order mark, when there may be links in
/// it. Most files have none, and are not gone through further.
fn text_of(bytes: &[u8]) -> Read<Option<&str>> {
    let has = |brackets: &[u8]| memmem::find(bytes, brackets).is_some();
    // In UTF-16, each has a zero before or after it.
    if has(b"[\0[\0") || has(b"\0[\0[") {
        return Err(NOT_TEXT);
    }
    if !has(b"[[") {
        return Ok(None);
    }
    let text = bytes.strip_prefix(MARK).unwrap_or(bytes);
    std::str::from_utf8(text).map(Some).map_err(|_| NOT_TEXT)
}

fn find(text: &str, separator: u8) -> Vec<Found> {
    let mut found: Vec<Found> = Vec::new();
    scan(text, separator, |field| {
        let Some(source) = text.get(field.range.clone()) else {
            return;
        };
        if !source.contains("[[") {
            return;
        }
        let value = read_field(source);
        let Some((target, name)) = link_in(&value) else {
            return;
        };
        let at = found.len();
        found.push(Found {
            link: SheetLink {
                link: Link {
                    target: name,
                    range: at..at + 1,
                    syntax: LinkSyntax::CellWikilink,
                },
                cells: vec![SheetCell {
                    sheet: None,
                    cell: format!("{}{}", letters(field.column), field.row + 1),
                }],
            },
            field: field.range,
            value,
            target,
        });
    });
    found
}

/// The link that a cell with the text `value` is, as `csvLinkIn` in `links.ts`
/// has it: where its target is, and the target.
fn link_in(value: &str) -> Option<(Range<usize>, String)> {
    let is_space = |char: char| char.is_whitespace() || char == '\u{feff}';
    let written = value.trim_matches(is_space);
    let inner = written.strip_prefix("[[")?.strip_suffix("]]")?;
    if inner.contains(['[', ']', '\r', '\n']) {
        return None;
    }
    let (link, _) = wikilink(value, value.find("[[")?)?;
    Some((link.range, link.target))
}

/// Calls `take` with each field of `text`, in order.
fn scan(text: &str, separator: u8, mut take: impl FnMut(Field)) {
    let bytes = text.as_bytes();
    let (mut row, mut column, mut start) = (0, 0, 0);
    let mut quoted = false;
    let mut index = 0;
    while let Some(&byte) = bytes.get(index) {
        // A quote inside a quoted field is doubled, so it closes and opens again.
        if quoted {
            quoted = byte != b'"';
        } else if byte == b'"' {
            // Only a field that starts with a quote is quoted (`5" pipe` is not).
            quoted = index == start || (bytes[start] == b'"' && bytes[index - 1] == b'"');
        } else if byte == separator || byte == b'\n' || byte == b'\r' {
            let range = start..index;
            take(Field { range, row, column });
            if byte == separator {
                column += 1;
            } else {
                (row, column) = (row + 1, 0);
                if byte == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
                    index += 1;
                }
            }
            start = index + 1;
        }
        index += 1;
    }
    if start < bytes.len() || column > 0 {
        let range = start..bytes.len();
        take(Field { range, row, column });
    }
}

/// Rows looked at to tell which separator a file uses.
const SAMPLE_ROWS: usize = 10;

/// What a row that is not blank could be split at, quoted fields aside.
#[derive(Default, Clone, Copy)]
struct Splits {
    tabs: usize,
    semicolons: usize,
    commas: usize,
    /// Commas that more likely stand in a number or a text: `1,5`, `Doe, Jo`.
    text_commas: usize,
}

fn sample_rows(text: &str) -> Vec<Splits> {
    let bytes = text.as_bytes();
    let mut rows = Vec::new();
    let mut row = Splits::default();
    let (mut quoted, mut blank) = (false, true);
    for index in 0..=bytes.len() {
        let byte = bytes.get(index).copied();
        if quoted {
            quoted = byte != Some(b'"');
            continue;
        }
        let Some(byte) = byte.filter(|byte| !matches!(byte, b'\n' | b'\r')) else {
            if !blank {
                rows.push(row);
            }
            if rows.len() == SAMPLE_ROWS {
                break;
            }
            (row, blank) = (Splits::default(), true);
            continue;
        };
        blank = false;
        let before = index.checked_sub(1).and_then(|at| bytes.get(at)).copied();
        match byte {
            // At the start of a field, or doubled inside one.
            b'"' => {
                quoted = before
                    .is_none_or(|byte| matches!(byte, b'"' | b'\t' | b';' | b',' | b'\n' | b'\r'));
            }
            b'\t' => row.tabs += 1,
            b';' => row.semicolons += 1,
            b',' => {
                row.commas += 1;
                let after = text.get(index + 1..).and_then(|rest| rest.chars().next());
                let in_number = before.is_some_and(|byte| byte.is_ascii_digit())
                    && after.is_some_and(|char| char.is_ascii_digit());
                let in_text = before.is_some_and(|byte| !matches!(byte, b'\n' | b'\r'))
                    && after.is_some_and(|char| char.is_whitespace() || char == '\u{feff}');
                if in_number || in_text {
                    row.text_commas += 1;
                }
            }
            _ => {}
        }
    }
    rows
}

/// The separator a file uses; see `separatorOf` in `csv.ts`.
fn separator_of(text: &str) -> u8 {
    let rows = sample_rows(text);
    let Some(first) = rows.first() else {
        return b',';
    };
    let even = |count: fn(&Splits) -> usize| {
        rows.len() > 1 && count(first) > 0 && rows.iter().all(|row| count(row) == count(first))
    };
    let commas = even(|row| row.commas);
    if commas && rows.iter().any(|row| row.commas > row.text_commas) {
        return b',';
    }
    if even(|row| row.tabs) {
        b'\t'
    } else if even(|row| row.semicolons) {
        b';'
    } else if commas || first.commas > 0 {
        b','
    } else if first.semicolons > 0 {
        b';'
    } else if first.tabs > 0 {
        b'\t'
    } else {
        b','
    }
}

/// The text a field written as `source` holds.
fn read_field(source: &str) -> String {
    let Some(rest) = source.strip_prefix('"') else {
        return source.to_owned();
    };
    let bytes = rest.as_bytes();
    let mut close = 0;
    while let Some(byte) = bytes.get(close) {
        if *byte == b'"' {
            if bytes.get(close + 1) != Some(&b'"') {
                break;
            }
            close += 1;
        }
        close += 1;
    }
    // What follows the closing quote belongs to the field, as in Excel.
    let (quoted, after) = rest.split_at(close);
    quoted.replace("\"\"", "\"") + after.strip_prefix('"').unwrap_or(after)
}

/// The letters of a column, counted from 0.
fn letters(column: usize) -> String {
    let mut letters = Vec::new();
    let mut left = column + 1;
    while left > 0 {
        left -= 1;
        letters.push(char::from(b"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[left % 26]));
        left /= 26;
    }
    letters.iter().rev().collect()
}
