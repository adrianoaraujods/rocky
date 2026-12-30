//! The cells of an `.xlsx` workbook that is a template, filled in. Their text
//! is mostly in one part for all sheets, some in the cells themselves. A table
//! has the text of its header cells again, and Excel says that a workbook where
//! the two differ is damaged.
//!
//! Formulas stay as they are. What they last came to is filled in where it has
//! a mark, and Excel is told to work them all out again.

use std::collections::BTreeMap;
use std::ops::{ControlFlow, Range};

use memchr::memmem;
use quick_xml::Reader;
use quick_xml::escape::{escape, unescape};
use quick_xml::events::{BytesStart, Event};

use super::package::{DAMAGED, Package, Read};
use super::xlsx::{SIGNED, Workbook, each_attribute, each_element, open, tables, text_of};
use super::{edited, unreadable};
use crate::template::{Problem, TemplateValues, as_text, marks};

type Edits = BTreeMap<usize, (Range<usize>, String)>;

/// The workbook filled in; `None` when it has no marks.
pub(super) fn fill(bytes: &[u8], values: &TemplateValues) -> Result<Option<Vec<u8>>, Problem> {
    let package = open(bytes).map_err(unreadable)?;
    let mut filling = Filling {
        workbook: Workbook::of(&package).map_err(unreadable)?,
        package,
        values,
        contents: BTreeMap::new(),
    };
    filling.fill()?;
    let Filling {
        package, contents, ..
    } = filling;
    if contents.is_empty() {
        return Ok(None);
    }
    if package.has_folder("_xmlsignatures") {
        return Err(unreadable(SIGNED));
    }
    package.with(&contents).map(Some).map_err(unreadable)
}

struct Filling<'a> {
    package: Package<'a>,
    workbook: Workbook,
    values: &'a TemplateValues,
    /// The parts that change.
    contents: BTreeMap<usize, Vec<u8>>,
}

impl Filling<'_> {
    fn fill(&mut self) -> Result<(), Problem> {
        let sheets = self.workbook.sheets(&self.package).map_err(unreadable)?;
        if let Some(name) = self.workbook.shared_strings() {
            self.fill_shared(&name, &sheets)?;
        }
        for (sheet, part) in &sheets {
            self.fill_sheet(sheet, part)?;
            for table in tables(&self.package, part).map_err(unreadable)? {
                self.fill_table(sheet, &table)?;
            }
        }
        if !self.contents.is_empty() {
            self.recalculate().map_err(unreadable)?;
        }
        Ok(())
    }

    /// The text of the part `name`, when it may have marks. Few parts do, and
    /// the others can be too large to hold.
    fn text(&self, name: &str) -> Read<Option<(usize, String)>> {
        let Some(part) = self.package.part(name) else {
            return Ok(None);
        };
        let mut found = false;
        let mut last = None;
        self.package.unpack(part, |piece| {
            let parted = last == Some(b'{') && piece.first() == Some(&b'{');
            last = piece.last().copied().or(last);
            found = parted || memmem::find(piece, b"{{").is_some();
            Ok(if found {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            })
        })?;
        if !found {
            return Ok(None);
        }
        Ok(Some((part, text_of(self.package.read(part)?)?)))
    }

    fn change(&mut self, part: usize, text: &str, edits: &Edits) -> Read<()> {
        if !edits.is_empty() {
            let written = edited(text, edits).ok_or(DAMAGED)?;
            self.contents.insert(part, written.into_bytes());
        }
        Ok(())
    }

    fn fill_shared(&mut self, name: &str, sheets: &[(String, String)]) -> Result<(), Problem> {
        let Some((part, text)) = self.text(name).map_err(unreadable)? else {
            return Ok(());
        };
        let mut edits = Edits::new();
        for (index, string) in strings(&text).map_err(unreadable)?.iter().enumerate() {
            let filled = match fill_string(&text, string, self.values) {
                Ok(filled) => filled,
                // One that no cell has any more says nothing.
                Err(problem) => match self.cell_with(index, sheets).map_err(unreadable)? {
                    Some(cell) => return Err(problem.within(cell)),
                    None => continue,
                },
            };
            edits.extend(filled);
        }
        self.change(part, &text, &edits).map_err(unreadable)
    }

    /// The first cell that has the shared text `index`, in words.
    fn cell_with(&self, index: usize, sheets: &[(String, String)]) -> Read<Option<String>> {
        for (sheet, part) in sheets {
            let Some(part) = self.package.part(part) else {
                continue;
            };
            let text = text_of(self.package.read(part)?)?;
            let has_it = |cell: &Cell| {
                let value = cell.value.clone().and_then(|place| text.get(place));
                cell.kind == "s" && value.and_then(|value| value.trim().parse().ok()) == Some(index)
            };
            if let Some(cell) = cells(&text)?.iter().find(|cell| has_it(cell)) {
                return Ok(Some(place(&cell.name, sheet)));
            }
        }
        Ok(None)
    }

    fn fill_sheet(&mut self, sheet: &str, name: &str) -> Result<(), Problem> {
        let Some((part, text)) = self.text(name).map_err(unreadable)? else {
            return Ok(());
        };
        let mut edits = Edits::new();
        for cell in cells(&text).map_err(unreadable)? {
            let filled = match cell.value {
                // The text a formula came to.
                Some(value) if cell.kind == "str" => {
                    let value = Piece {
                        tag: value.start..value.start,
                        inner: value,
                    };
                    fill_string(&text, &[value], self.values)
                }
                _ => fill_string(&text, &cell.text, self.values),
            };
            edits.extend(filled.map_err(|problem| problem.within(place(&cell.name, sheet)))?);
        }
        self.change(part, &text, &edits).map_err(unreadable)
    }

    fn fill_table(&mut self, sheet: &str, name: &str) -> Result<(), Problem> {
        let Some((part, text)) = self.text(name).map_err(unreadable)? else {
            return Ok(());
        };
        let headers = attributes(&text, "tableColumn", "name").map_err(unreadable)?;
        let mut edits = Edits::new();
        for (range, header) in headers {
            // An attribute has no line breaks, so they are written as codes.
            let filled = self.values.fill_with(&header, |value| {
                let value = encoded(&value);
                value.replace('\t', "_x0009_").replace('\n', "_x000A_")
            });
            let filled =
                filled.map_err(|problem| problem.within(format!("a table in “{sheet}”")))?;
            if let Some(filled) = filled {
                edits.insert(range.start, (range, escape(filled.as_str()).into_owned()));
            }
        }
        self.change(part, &text, &edits).map_err(unreadable)
    }

    fn recalculate(&mut self) -> Read<()> {
        let part = self.package.part(&self.workbook.name).ok_or(DAMAGED)?;
        let text = text_of(self.package.read(part)?)?;
        let mut edits = Edits::new();
        let on_load = attributes(&text, "calcPr", "fullCalcOnLoad")?;
        if let Some((range, _)) = on_load.into_iter().next() {
            edits.insert(range.start, (range, "1".into()));
        } else {
            each_tag(&text, |tag, element| {
                if element.local_name().as_ref() == "calcPr" {
                    let name = tag.start + 1 + element.name().as_ref().len();
                    edits.insert(name, (name..name, " fullCalcOnLoad=\"1\"".into()));
                }
            })?;
        }
        self.change(part, &text, &edits)
    }
}

fn place(cell: &str, sheet: &str) -> String {
    format!("cell {cell} of “{sheet}”")
}

/// Calls `take` with where each tag that opens an element is, and the element.
fn each_tag<'a>(text: &'a str, mut take: impl FnMut(Range<usize>, &BytesStart<'a>)) -> Read<()> {
    each_part(text, |part| {
        if let Part::Open(tag, element, _) = part {
            take(tag, element);
        }
    })
}

enum Part<'p, 'a> {
    /// A tag, and whether its element ends with it.
    Open(Range<usize>, &'p BytesStart<'a>, bool),
    /// Where a closing tag starts, and its element's name.
    Close(usize, &'p str),
}

fn each_part<'a>(text: &'a str, mut take: impl FnMut(Part<'_, 'a>)) -> Read<()> {
    let start = text.len() - text.trim_start_matches('\u{feff}').len();
    let mut reader = Reader::from_str(&text[start..]);
    let at = |reader: &Reader<&[u8]>| {
        usize::try_from(reader.buffer_position()).map(|position| start + position)
    };
    loop {
        let from = at(&reader).map_err(|_| DAMAGED)?;
        let event = reader.read_event().map_err(|_| DAMAGED)?;
        let to = at(&reader).map_err(|_| DAMAGED)?;
        match event {
            Event::Start(element) => take(Part::Open(from..to, &element, false)),
            Event::Empty(element) => take(Part::Open(from..to, &element, true)),
            Event::End(element) => take(Part::Close(from, element.local_name().as_ref())),
            Event::DocType(_) => return Err(DAMAGED),
            Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

/// What the attribute `name` of each `element` says, and where, inside its
/// quotes.
fn attributes(text: &str, element: &str, name: &str) -> Read<Vec<(Range<usize>, String)>> {
    let mut found = Vec::new();
    each_element(text, |one| {
        if one.local_name().as_ref() != element {
            return Ok(());
        }
        each_attribute(one, |own, prefixed, value, written| {
            if own == name && !prefixed {
                // What is read is part of the text, not a copy.
                let start = (written.as_ptr() as usize).wrapping_sub(text.as_ptr() as usize);
                found.push((start..start.wrapping_add(written.len()), value.into_owned()));
            }
        })
    })?;
    Ok(found)
}

/// A `<t>`: text in one format, of which a cell can have several.
struct Piece {
    tag: Range<usize>,
    inner: Range<usize>,
}

/// Gathers the text of an element from the parts inside it.
#[derive(Default)]
struct Pieces {
    /// The tag of the `<t>` that is open.
    open: Option<Range<usize>>,
    /// Inside the reading aid of Japanese text, which is no part of it.
    in_reading: bool,
    found: Vec<Piece>,
}

impl Pieces {
    fn take(&mut self, part: &Part) {
        match part {
            Part::Open(tag, element, false) => match element.local_name().as_ref() {
                "rPh" => self.in_reading = true,
                "t" if !self.in_reading => self.open = Some(tag.clone()),
                _ => {}
            },
            Part::Open(..) => {}
            Part::Close(_, "rPh") => self.in_reading = false,
            Part::Close(at, "t") => {
                if let Some(tag) = self.open.take() {
                    let inner = tag.end..*at;
                    self.found.push(Piece { tag, inner });
                }
            }
            Part::Close(..) => {}
        }
    }
}

/// The shared texts, in order.
fn strings(text: &str) -> Read<Vec<Vec<Piece>>> {
    let mut strings = Vec::new();
    let mut pieces = Pieces::default();
    each_part(text, |part| {
        pieces.take(&part);
        let ends = match &part {
            Part::Open(_, element, is_empty) => *is_empty && element.local_name().as_ref() == "si",
            Part::Close(_, name) => *name == "si",
        };
        if ends {
            strings.push(std::mem::take(&mut pieces).found);
        }
    })?;
    Ok(strings)
}

#[derive(Default)]
struct Cell {
    name: String,
    /// What its value is: `s` for the number of a shared text.
    kind: String,
    value: Option<Range<usize>>,
    /// The text that is in the cell itself.
    text: Vec<Piece>,
}

fn cells(text: &str) -> Read<Vec<Cell>> {
    let mut cells = Vec::new();
    let mut cell: Option<Cell> = None;
    let mut pieces = Pieces::default();
    let mut value = None;
    let mut damaged = None;
    each_part(text, |part| {
        pieces.take(&part);
        match part {
            Part::Open(tag, element, false) => match element.local_name().as_ref() {
                "c" => {
                    let mut one = Cell::default();
                    let read = each_attribute(element, |name, _, value, _| match name {
                        "r" => one.name = value.into_owned(),
                        "t" => one.kind = value.into_owned(),
                        _ => {}
                    });
                    damaged = damaged.or(read.err());
                    cell = Some(one);
                    pieces = Pieces::default();
                }
                "v" => value = Some(tag.end),
                _ => {}
            },
            Part::Close(at, "v") => {
                if let (Some(cell), Some(start)) = (&mut cell, value.take()) {
                    cell.value = Some(start..at);
                }
            }
            Part::Close(_, "c") => {
                if let Some(mut cell) = cell.take() {
                    cell.text = std::mem::take(&mut pieces).found;
                    cells.push(cell);
                }
            }
            _ => {}
        }
    })?;
    damaged.map_or(Ok(cells), Err)
}

/// The changes that fill in a text of several pieces. A mark can go over some
/// of them: its value is in the format of its start.
fn fill_string(text: &str, pieces: &[Piece], values: &TemplateValues) -> Result<Edits, Problem> {
    let mut said = String::new();
    let mut ends = Vec::new();
    for piece in pieces {
        let inner = text.get(piece.inner.clone()).unwrap_or_default();
        if inner.contains('<') {
            // Not escaped but in a CDATA section, as no known app writes it.
            return Err(unreadable("has text in a form Rocky does not know"));
        }
        said.push_str(&unescape(inner).map_err(|_| unreadable(DAMAGED))?);
        ends.push(said.len());
    }
    let marks = marks(&said);
    let mut edits = Edits::new();
    if marks.is_empty() {
        return Ok(edits);
    }
    let mut written = vec![String::new(); pieces.len()];
    let piece_at = |at: usize| ends.iter().position(|end| at < *end);
    // What is between the marks stays in its piece.
    let keep = |written: &mut Vec<String>, range: Range<usize>| {
        let mut start = 0;
        for (piece, end) in ends.iter().enumerate() {
            let own = range.start.max(start)..range.end.min(*end);
            if own.start < own.end {
                written[piece].push_str(&said[own]);
            }
            start = *end;
        }
    };
    let mut from = 0;
    for mark in marks {
        keep(&mut written, from..mark.range.start);
        let value = as_text(&values.of(&mark)?);
        if let Some(piece) = piece_at(mark.range.start) {
            written[piece].push_str(&encoded(&value));
        }
        from = mark.range.end;
    }
    keep(&mut written, from..said.len());
    for (piece, new) in pieces.iter().zip(written) {
        let tag = text.get(piece.tag.clone()).unwrap_or_default();
        if !tag.is_empty() && new.trim() != new && !tag.contains("xml:space") {
            let end = piece.tag.end - 1;
            edits.insert(end, (end..end, " xml:space=\"preserve\"".into()));
        }
        let new = escape(new.as_str()).into_owned();
        edits.insert(piece.inner.start, (piece.inner.clone(), new));
    }
    Ok(edits)
}

/// `value` as a cell has it: `_x000D_` there stands for a character.
fn encoded(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for (at, char) in value.char_indices() {
        let is_code = char == '_'
            && value.as_bytes().get(at..at + 7).is_some_and(|code| {
                code[1] == b'x' && code[6] == b'_' && code[2..6].iter().all(u8::is_ascii_hexdigit)
            });
        match char {
            '_' if is_code => encoded.push_str("_x005F_"),
            '\t' | '\n' => encoded.push(char),
            char if char.is_ascii_control() => {
                encoded.push_str(&format!("_x{:04X}_", u32::from(char)));
            }
            char => encoded.push(char),
        }
    }
    encoded
}
