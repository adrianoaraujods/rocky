//! The links of an `.xlsx` workbook to files. A cell's link is a relationship
//! of its sheet, in a small part of its own, which is all a new address needs
//! to change. The sheets themselves are only gone through for the cells of the
//! links that may lead into the vault.
//!
//! Not read: `HYPERLINK()` formulas, whose address can be worked out from other
//! cells and which Rocky does not follow either, and the links of shapes and
//! pictures, which are in no cell.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::{ControlFlow, Range};
use std::sync::Arc;

use memchr::memmem;
use quick_xml::escape::escape;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};

use super::package::{DAMAGED, Package, Read, TOO_LARGE};
use super::{Changed, SheetCell, SheetLink, edited};
use crate::links::{Link, LinkSyntax, has_url_scheme};

/// What a file starts with that is encrypted, as Office does with a password.
const COMPOUND: &[u8] = &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

pub(super) const SIGNED: &str = "is signed, which any change would undo";

/// The most the list of a sheet's links may have.
const LARGEST_LIST: usize = 32 * 1024 * 1024;

/// A link, and where its address is.
struct Found {
    link: SheetLink,
    part: usize,
    /// The address, inside its quotes.
    place: Range<usize>,
    /// What follows the path in it: a heading, from its `#` on.
    rest: String,
}

pub(super) fn links(bytes: &[u8]) -> Read<Vec<SheetLink>> {
    let found = find(&open(bytes)?)?;
    Ok(found.into_iter().map(|found| found.link).collect())
}

/// The workbook with the links to each of `targets`, a key, leading to its
/// value.
pub(super) fn rewrite(bytes: &[u8], targets: &BTreeMap<&str, &str>) -> Read<Changed> {
    let package = open(bytes)?;
    if package.has_folder("_xmlsignatures") {
        return Err(SIGNED);
    }
    let mut edits: BTreeMap<usize, BTreeMap<usize, (Range<usize>, String)>> = BTreeMap::new();
    let mut kept = BTreeSet::new();
    for found in find(&package)? {
        let target = found.link.link.target.as_str();
        let Some(new) = targets.get(target) else {
            continue;
        };
        let path = new.strip_suffix(found.rest.as_str()).unwrap_or(new);
        let address = address(path) + &found.rest;
        if vault_target(&address).is_none_or(|(target, _)| target != **new) {
            kept.insert(target.to_owned());
            continue;
        }
        let edits = edits.entry(found.part).or_default();
        edits.insert(
            found.place.start,
            (found.place, escape(address.as_str()).into_owned()),
        );
    }
    let mut contents = BTreeMap::new();
    for (part, edits) in edits {
        let text = text_of(package.read(part)?)?;
        contents.insert(part, edited(&text, &edits).ok_or(DAMAGED)?.into_bytes());
    }
    Ok((package.with(&contents)?, kept))
}

pub(super) fn open(bytes: &[u8]) -> Read<Package<'_>> {
    if bytes.starts_with(COMPOUND) {
        return Err("is protected by a password, or in the format of an older Excel");
    }
    Package::open(bytes)
}

pub(super) fn text_of(bytes: Vec<u8>) -> Read<String> {
    String::from_utf8(bytes).map_err(|_| "has a part that is not UTF-8")
}

/// Where the parts of a workbook are.
pub(super) struct Workbook {
    /// The name of its own part.
    pub name: String,
    relationships: Vec<Relationship>,
}

impl Workbook {
    pub fn of(package: &Package) -> Read<Self> {
        let root = part_text(package, "_rels/.rels")?;
        let name = relationships(&root)?
            .into_iter()
            .find(|one| one.kind.ends_with("/officeDocument"))
            .map(|one| part_name("", &one.target))
            .ok_or(DAMAGED)?;
        let own = part_text(package, &relationships_of(&name))?;
        Ok(Self {
            relationships: relationships(&own)?,
            name,
        })
    }

    /// The name of each sheet and that of its part, in order.
    pub fn sheets(&self, package: &Package) -> Read<Vec<(String, String)>> {
        let sheets = sheets(&part_text(package, &self.name)?)?.into_iter();
        let part_of = |id: &str| {
            let one = self.relationships.iter().rfind(|one| one.id == id)?;
            Some(part_name(&self.name, &one.target))
        };
        Ok(sheets
            .filter_map(|(name, id)| Some((name, part_of(&id)?)))
            .collect())
    }

    /// The part that has the text of most cells, when there is one.
    pub fn shared_strings(&self) -> Option<String> {
        let mut parts = self.relationships.iter();
        let one = parts.find(|one| one.kind.ends_with("/sharedStrings"))?;
        Some(part_name(&self.name, &one.target))
    }
}

/// The tables of the sheet in the part `sheet`, by their parts' names.
pub(super) fn tables(package: &Package, sheet: &str) -> Read<Vec<String>> {
    let name = relationships_of(sheet);
    if package.part(&name).is_none() {
        return Ok(Vec::new());
    }
    let found = relationships(&part_text(package, &name)?)?;
    let tables = found.iter().filter(|one| one.kind.ends_with("/table"));
    Ok(tables.map(|one| part_name(sheet, &one.target)).collect())
}

fn part_text(package: &Package, name: &str) -> Read<String> {
    text_of(package.read(package.part(name).ok_or(DAMAGED)?)?)
}

fn find(package: &Package) -> Read<Vec<Found>> {
    let mut found = Vec::new();
    for (name, sheet) in Workbook::of(package)?.sheets(package)? {
        // Most sheets have no links, and so no such part.
        let Some(part) = package.part(&relationships_of(&sheet)) else {
            continue;
        };
        let text = text_of(package.read(part)?)?;
        let links: Vec<(Relationship, String, String)> = relationships(&text)?
            .into_iter()
            .filter(|one| one.external && one.kind.ends_with("/hyperlink"))
            .filter_map(|one| {
                let (target, rest) = vault_target(&one.target)?;
                Some((one, target, rest))
            })
            .collect();
        if links.is_empty() {
            continue;
        }
        let mut cells = cells(package, package.part(&sheet).ok_or(DAMAGED)?, &name)?;
        for (one, target, rest) in links {
            // One that no cell has any more.
            let Some(cells) = cells.remove(&one.id) else {
                continue;
            };
            let at = found.len();
            let link = Link {
                target,
                range: at..at + 1,
                syntax: LinkSyntax::Hyperlink,
            };
            found.push(Found {
                link: SheetLink { link, cells },
                part,
                place: one.place,
                rest,
            });
        }
    }
    Ok(found)
}

/// Calls `take` with each element of `text`.
pub(super) fn each_element<'a>(
    text: &'a str,
    mut take: impl FnMut(&BytesStart<'a>) -> Read<()>,
) -> Read<()> {
    let mut reader = Reader::from_str(text.strip_prefix('\u{feff}').unwrap_or(text));
    loop {
        match reader.read_event().map_err(|_| DAMAGED)? {
            Event::Start(element) | Event::Empty(element) => take(&element)?,
            // No part may have one, and it could define entities without end.
            Event::DocType(_) => return Err(DAMAGED),
            Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

/// Calls `take` with the name of each attribute, whether it has a prefix, what
/// it says and how that is written.
pub(super) fn each_attribute(
    element: &BytesStart,
    mut take: impl FnMut(&str, bool, Cow<str>, &str),
) -> Read<()> {
    for attribute in element.attributes().with_checks(false) {
        let attribute = attribute.map_err(|_| DAMAGED)?;
        let value = attribute
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|_| DAMAGED)?;
        let name = attribute.key.local_name();
        let prefixed = attribute.key.prefix().is_some();
        take(name.as_ref(), prefixed, value, &attribute.value);
    }
    Ok(())
}

struct Relationship {
    id: String,
    kind: String,
    target: String,
    external: bool,
    /// Where the target is in the text, inside its quotes.
    place: Range<usize>,
}

fn relationships(text: &str) -> Read<Vec<Relationship>> {
    let mut found = Vec::new();
    each_element(text, |element| {
        if element.local_name().as_ref() != "Relationship" {
            return Ok(());
        }
        let mut one = Relationship {
            id: String::new(),
            kind: String::new(),
            target: String::new(),
            external: false,
            place: 0..0,
        };
        let mut outside = false;
        each_attribute(element, |name, _, value, written| match name {
            "Id" => one.id = value.into_owned(),
            "Type" => one.kind = value.into_owned(),
            "TargetMode" => one.external = value == "External",
            "Target" => {
                one.target = value.into_owned();
                // What is read is part of the text, not a copy.
                let start = (written.as_ptr() as usize).wrapping_sub(text.as_ptr() as usize);
                one.place = start..start.wrapping_add(written.len());
                outside = text.get(one.place.clone()) != Some(written);
            }
            _ => {}
        })?;
        if outside {
            return Err(DAMAGED);
        }
        found.push(one);
        Ok(())
    })?;
    Ok(found)
}

/// The name of each sheet and the id of its relationship, in order.
fn sheets(text: &str) -> Read<Vec<(String, String)>> {
    let mut found = Vec::new();
    each_element(text, |element| {
        if element.local_name().as_ref() == "sheet" {
            let mut sheet = (String::new(), String::new());
            each_attribute(element, |name, prefixed, value, _| match name {
                "name" => sheet.0 = value.into_owned(),
                "id" if prefixed => sheet.1 = value.into_owned(),
                _ => {}
            })?;
            found.push(sheet);
        }
        Ok(())
    })?;
    Ok(found)
}

/// The cells of each link of the sheet in `part`, by the link's relationship.
fn cells(package: &Package, part: usize, sheet: &str) -> Read<HashMap<String, Vec<SheetCell>>> {
    let mut list = LinkList::default();
    package.unpack(part, |piece| list.take(piece))?;
    let list = text_of(list.text)?;
    let sheet: Arc<str> = sheet.into();
    let mut cells: HashMap<String, Vec<SheetCell>> = HashMap::new();
    each_element(&list, |element| {
        let (mut cell, mut id) = (String::new(), None);
        each_attribute(element, |name, prefixed, value, _| match name {
            "ref" => cell = value.into_owned(),
            "id" if prefixed => id = Some(value.into_owned()),
            _ => {}
        })?;
        let is_cell = |cell: &str| {
            !cell.is_empty()
                && cell
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b':')
        };
        if let Some(id) = id
            && is_cell(&cell)
        {
            cells.entry(id).or_default().push(SheetCell {
                sheet: Some(Arc::clone(&sheet)),
                cell,
            });
        }
        Ok(())
    })?;
    Ok(cells)
}

/// Takes the `<hyperlinks>` element out of a sheet that goes by in pieces. It
/// comes after all of the cells, which may be hundreds of megabytes.
#[derive(Default)]
struct LinkList {
    /// The end of what went by, or, once the element began, all of it.
    text: Vec<u8>,
    /// The name of the element, prefix included, once it began.
    name: Option<Vec<u8>>,
    /// Up to where the text was searched.
    searched: usize,
}

const LIST: &[u8] = b"hyperlinks";
/// More than a tag's name has before and after that.
const TAG: usize = 256;

impl LinkList {
    fn take(&mut self, piece: &[u8]) -> Read<ControlFlow<()>> {
        self.text.extend_from_slice(piece);
        if self.name.is_none() {
            let starts = memmem::find_iter(&self.text, LIST);
            let start = starts.filter_map(|at| tag_at(&self.text, at)).next();
            let Some(tag) = start else {
                let gone = self.text.len().saturating_sub(TAG);
                self.text.drain(..gone);
                return Ok(ControlFlow::Continue(()));
            };
            self.name = self.text.get(tag.start + 1..tag.end).map(<[u8]>::to_vec);
            self.text.drain(..tag.start);
        }
        let name = self.name.as_deref().unwrap_or_default();
        let close = [b"</", name].concat();
        let from = self.searched.min(self.text.len());
        if let Some(at) = memmem::find(&self.text[from..], &close) {
            self.text.truncate(from + at);
            self.text.extend_from_slice(&close);
            self.text.push(b'>');
            return Ok(ControlFlow::Break(()));
        }
        if self.text.len() > LARGEST_LIST {
            return Err(TOO_LARGE);
        }
        self.searched = self.text.len().saturating_sub(close.len());
        Ok(ControlFlow::Continue(()))
    }
}

/// The start of the tag, up to the end of its name, whose name ends in
/// [`LIST`] at `at`. A sheet can be made of that name, so this looks back only
/// from one that ends as a tag's does, and never past the end of another.
fn tag_at(text: &[u8], at: usize) -> Option<Range<usize>> {
    let end = at + LIST.len();
    let ends_name = |byte: &u8| byte.is_ascii_whitespace() || *byte == b'>';
    if !text.get(end).is_some_and(ends_name) {
        return None;
    }
    let before = text.get(..at)?;
    let is_outside = |byte: &u8| ends_name(byte) || matches!(byte, b'<' | b'/' | b'!');
    let start = before.iter().rposition(is_outside)?;
    let (tag, prefix) = before.get(start..)?.split_first()?;
    let is_name = prefix.is_empty() || prefix.ends_with(b":");
    (*tag == b'<' && is_name).then_some(start..end)
}

/// The part that has the relationships of `part`.
fn relationships_of(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((folder, name)) => format!("{folder}/_rels/{name}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

/// The part that `target`, in the relationships of `from`, names.
fn part_name(from: &str, target: &str) -> String {
    let target = target.replace('\\', "/");
    let mut segments: Vec<&str> = match from.rsplit_once('/') {
        Some((folder, _)) if !target.starts_with('/') => folder.split('/').collect(),
        _ => Vec::new(),
    };
    for segment in target.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            segment => segments.push(segment),
        }
    }
    segments.join("/")
}

/// The link target that the address of a hyperlink is, as the app opens it
/// (`leadsTo` in `packages/spreadsheet-frame/src/links.ts`), and what follows
/// the path in it. `None` for one that leads out of the vault or to a place in
/// the workbook.
fn vault_target(address: &str) -> Option<(String, String)> {
    if has_url_scheme(address) {
        return None;
    }
    let (path, rest) = address.split_at(address.find('#').unwrap_or(address.len()));
    let path = path.replace('\\', "/");
    let path = percent_decoded(&path).unwrap_or(path);
    // What follows it would be a heading.
    if path.is_empty() || path.contains('#') {
        return None;
    }
    // Without this it would be a name to find anywhere in the vault.
    let is_path = ["/", "./", "../"].iter().any(|one| path.starts_with(one));
    let from = if is_path { "" } else { "./" };
    Some((format!("{from}{path}{rest}"), rest.to_owned()))
}

/// `text` with its `%XX` read, as `decodeURIComponent` does it: nothing when
/// one of them is no such thing.
fn percent_decoded(text: &str) -> Option<String> {
    let mut decoded = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    let digit = |byte: Option<u8>| char::from(byte?).to_digit(16);
    while let Some(byte) = bytes.next() {
        decoded.push(if byte == b'%' {
            let value = digit(bytes.next())? * 16 + digit(bytes.next())?;
            u8::try_from(value).ok()?
        } else {
            byte
        });
    }
    String::from_utf8(decoded).ok()
}

/// The address of a hyperlink to `path`, relative to the workbook, as Rocky
/// writes a new one (`hyperlinkTo` in `links.ts`).
fn address(path: &str) -> String {
    let path = path.strip_prefix("./").unwrap_or(path);
    let mut address = String::with_capacity(path.len());
    for char in path.chars() {
        if char.is_whitespace() || "%#?:\"<>[]{}|^`\\".contains(char) {
            for byte in char.encode_utf8(&mut [0; 4]).bytes() {
                address.push_str(&format!("%{byte:02X}"));
            }
        } else {
            address.push(char);
        }
    }
    address
}
