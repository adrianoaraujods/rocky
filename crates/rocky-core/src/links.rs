//! Links (ADR-0021): real Typst links with a `rocky:` scheme,
//! `#link("rocky:<target>")[text]`. They are read statically from a note's
//! source with `typst-syntax`, and their targets resolve against the vault
//! index.

use std::ops::Range;

use typst_syntax::ast::{self, AstNode};
use typst_syntax::{LinkedNode, Source, SyntaxKind};

use crate::VaultPath;
use crate::headings::Heading;

/// The scheme that marks a link to something in the vault.
pub const ROCKY_SCHEME: &str = "rocky:";

/// A `rocky:` link in a note's source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    /// The link target: the text after `rocky:`, unescaped.
    pub target: String,
    /// Byte range of the target in the note's text (inside the string
    /// literal, after `rocky:`).
    pub range: Range<usize>,
}

/// Every `rocky:` link in a note's `text`, in source order: each call to
/// `link` whose destination is a string starting with `rocky:`, in markup or
/// in code. Links in comments and raw text are not links.
pub fn extract_links(text: &str) -> Vec<Link> {
    // A detached source numbers its spans, so a node can be found by span.
    let source = Source::detached(text);
    let mut links = Vec::new();
    let mut stack = vec![LinkedNode::new(source.root())];
    while let Some(node) = stack.pop() {
        if node.kind() == SyntaxKind::FuncCall
            && let Some(link) = link_call(&node, text)
        {
            links.push(link);
        }
        let mut children: Vec<_> = node.children().collect();
        children.reverse();
        stack.extend(children);
    }
    links
}

/// The link a call to `link` makes, when it is a `rocky:` link.
fn link_call(node: &LinkedNode, text: &str) -> Option<Link> {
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
    let value = dest.get();
    let target = value.strip_prefix(ROCKY_SCHEME)?;
    let literal = node.find(dest.span())?.range();
    // Inside the quotes; after `rocky:` when it is written plainly.
    let inner = literal.start + 1..literal.end.saturating_sub(1).max(literal.start + 1);
    let range = if text
        .get(inner.clone())
        .is_some_and(|inner| inner.starts_with(ROCKY_SCHEME))
    {
        inner.start + ROCKY_SCHEME.len()..inner.end
    } else {
        inner
    };
    Some(Link {
        target: target.to_owned(),
        range,
    })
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
    /// Several notes (by name or alias) or files: the link is never resolved
    /// silently. The candidates are sorted by path.
    Ambiguous(Vec<VaultPath>),
}

/// A resolved link target: what it points at, and the heading a `#heading`
/// fragment points at when it matches one in the resolved note — label
/// first, then text (issue #63). `None` when the target has no fragment or
/// the fragment matches no heading (`rocky:Ideas#intro`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLink {
    pub resolution: Resolution,
    pub heading: Option<Heading>,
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
