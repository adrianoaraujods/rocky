//! Links (ADR-0021, scheme-less per ADR-0030): real Typst links,
//! `#link("<target>")[text]`, whose destination names something in the
//! vault. They are read statically from a note's source with `typst-syntax`,
//! and their targets resolve against the vault index. A destination with a
//! URL scheme (`https:`, `mailto:`, and the retired `rocky:`) is an external
//! link, not read.

use std::ops::Range;

use typst_syntax::ast::{self, AstNode};
use typst_syntax::{LinkedNode, SyntaxKind};

use crate::VaultPath;
use crate::headings::Heading;
use crate::properties::HeaderFormat;
use crate::property_links::{YamlQuote, header_links};
use crate::source::walk;

/// How a link is written in a note: a Typst `#link("…")` string, a Markdown
/// link `[text](…)`, a wikilink `[[…]]`, a wikilink in a property of a note
/// (ADR-0031, ADR-0037), or a plain name or path in any note's `parents` property,
/// which places the note in the tree (ADR-0025) and is not a backlink. A path in
/// a Typst note's `#import`, `#include`, `image("…")` or the like (ADR-0024) is
/// no link either, but follows a rename or move as they do. `Html` is the
/// `href` or `src` of a tag in a Markdown note (ADR-0035), always a path from
/// the note. The link of an element of a drawing (ADR-0038) is a wikilink
/// (`ElementWikilink`) or a path, as in a Markdown link (`ElementPath`), in a
/// JSON string; the file one of its pictures came from (`ElementFile`) is always
/// a path from the vault's root. The link of a spreadsheet's cell is a `Hyperlink` in an `.xlsx`
/// file, always a path from the file, and a `CellWikilink` in a `.csv` file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkSyntax {
    Typst,
    Markdown,
    Wikilink,
    Html,
    Property(YamlQuote),
    Parent(YamlQuote),
    TypstPath,
    ElementWikilink,
    ElementPath,
    ElementFile,
    Hyperlink,
    CellWikilink,
}

/// A link into the vault in a note's source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    /// The link target: the destination string, unescaped.
    pub target: String,
    /// Byte range of the target in the note's text: the whole string
    /// literal inside the quotes.
    pub range: Range<usize>,
    /// How the link is written.
    pub syntax: LinkSyntax,
}

/// Every vault link in a Typst note's `text`, in source order: the wikilinks
/// in its properties, then each call to `link` whose destination is a string
/// without a URL scheme, in markup or in code. Links in comments and raw text
/// are not links, and neither is `[[Ideas]]` in the body.
pub fn extract_links(text: &str) -> Vec<Link> {
    let mut links = header_links(text, HeaderFormat::Typst);
    walk(text, |node| {
        if node.kind() == SyntaxKind::FuncCall {
            links.extend(link_call(node));
        }
    });
    links
}

/// The link a call to `link` makes, when its destination is a vault link:
/// a string without a URL scheme.
pub(crate) fn link_call(node: &LinkedNode) -> Option<Link> {
    let call = node.cast::<ast::FuncCall>()?;
    let ast::Expr::Ident(callee) = call.callee() else {
        return None;
    };
    if callee.as_str() != "link" {
        return None;
    }
    let dest = call.args().items().find_map(|arg| match arg {
        ast::Arg::Pos(ast::Expr::Str(dest)) => Some(dest),
        ast::Arg::Named(named) if named.name().as_str() == "dest" => match named.expr() {
            ast::Expr::Str(dest) => Some(dest),
            _ => None,
        },
        _ => None,
    })?;
    let target = dest.get();
    if has_url_scheme(&target) {
        return None;
    }
    Some(Link {
        target: target.to_string(),
        range: Strings::of(node).inside_quotes(dest)?,
        syntax: LinkSyntax::Typst,
    })
}

/// Where the strings somewhere in a node are in the note. They are asked for in
/// the order they are written in, so the node is gone through once.
pub(crate) struct Strings<'a> {
    left: Vec<LinkedNode<'a>>,
}

impl<'a> Strings<'a> {
    pub fn of(node: &LinkedNode<'a>) -> Self {
        Self {
            left: vec![node.clone()],
        }
    }

    /// The whole literal of `string` inside its quotes, which a rename replaces.
    pub fn inside_quotes(&mut self, string: ast::Str<'a>) -> Option<Range<usize>> {
        while let Some(node) = self.left.pop() {
            if std::ptr::eq(node.get(), string.to_untyped()) {
                let Range { start, end } = node.range();
                return Some(start + 1..end.saturating_sub(1).max(start + 1));
            }
            self.left.extend(node.children().rev());
        }
        None
    }
}

/// Whether `dest` begins with a URL scheme — a letter, then letters, digits,
/// `+`, `-` or `.`, then `:` (the grammar of RFC 3986) — making it a link
/// outside the vault (`https://…`, `mailto:…`, and the retired `rocky:`
/// scheme, ADR-0030) rather than a link into it.
pub(crate) fn has_url_scheme(dest: &str) -> bool {
    let mut chars = dest.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    for c in chars {
        if c == ':' {
            return true;
        }
        if !(c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
            return false;
        }
    }
    false
}

/// A link target split into what it points at and the heading after `#`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Target<'a> {
    pub path: &'a str,
    pub heading: Option<&'a str>,
}

impl<'a> Target<'a> {
    pub fn parse(target: &'a str) -> Self {
        match target.split_once('#') {
            Some((path, heading)) => Self {
                path,
                heading: Some(heading),
            },
            None => Self {
                path: target,
                heading: None,
            },
        }
    }
}

/// What a link target points at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    /// Exactly one note or file.
    Resolved(VaultPath),
    /// Nothing in the vault.
    Missing,
    /// Several notes or files with the name, or, when none has it, several
    /// notes with the alias: the link is never resolved silently. The candidates are sorted by path.
    Ambiguous(Vec<VaultPath>),
}

/// A resolved link target: what it points at, and the heading a `#heading`
/// fragment points at when it matches one in the resolved note — label
/// first, then text (issue #63). `None` when the target has no fragment or
/// the fragment matches no heading (`Ideas#intro`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLink {
    pub resolution: Resolution,
    pub heading: Option<Heading>,
}

/// What an entry of the `parents` property leads to (ADR-0025). Serialized as
/// `@rocky/client`'s `ParentResolution`: its name as `status`, with the `path`
/// or the `candidates` it has.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum ParentResolution {
    /// A note, which is the folder note when the entry names a folder with one.
    Resolved { path: VaultPath },
    /// A folder without a folder note: a parent with nothing to open.
    Folder { path: VaultPath },
    /// No note or folder.
    Missing,
    /// Several notes or folders, sorted by path.
    Ambiguous { candidates: Vec<VaultPath> },
}

/// `path`, written relative to `folder` with `./` and `../` segments, as a
/// vault path; `None` when it climbs out of the vault.
pub(crate) fn join_relative(folder: &VaultPath, path: &str) -> Option<VaultPath> {
    let mut segments: Vec<&str> = folder.segments().collect();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop()?;
            }
            segment => segments.push(segment),
        }
    }
    VaultPath::new(&segments.join("/")).ok()
}

/// `path` relative to `from`'s folder, with `./` or `../` segments, as a
/// link target (`../Work/Ideas.typ`, `./Ideas.typ`).
pub(crate) fn relative_target(from: &VaultPath, path: &VaultPath) -> String {
    let parent = from.parent();
    let here: Vec<&str> = match &parent {
        Some(folder) => folder.segments().collect(),
        None => Vec::new(),
    };
    let there: Vec<&str> = path.segments().collect();
    let common = here
        .iter()
        .zip(there.iter())
        .take_while(|(a, b)| a == b)
        .count();
    let mut target = String::new();
    for _ in common..here.len() {
        target += "../";
    }
    if common == here.len() {
        target += "./";
    }
    target += &there[common..].join("/");
    target
}

/// Serialized as `@rocky/client`'s `LinkResolution`:
/// `{ status: "resolved", path, heading }`, `{ status: "missing", heading }`
/// or `{ status: "ambiguous", candidates, heading }`, with `heading` the
/// matched heading `{ text, label }` or null when the fragment matches none.
impl serde::Serialize for ResolvedLink {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(3))?;
        match &self.resolution {
            Resolution::Resolved(path) => {
                map.serialize_entry("status", "resolved")?;
                map.serialize_entry("path", path)?;
            }
            Resolution::Missing => map.serialize_entry("status", "missing")?,
            Resolution::Ambiguous(candidates) => {
                map.serialize_entry("status", "ambiguous")?;
                map.serialize_entry("candidates", candidates)?;
            }
        }
        map.serialize_entry("heading", &self.heading)?;
        map.end()
    }
}
