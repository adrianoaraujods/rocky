//! Reads everything the index wants from a Typst note in one parse: its links,
//! headings, and the files it names by path. Parsing is most of what opening a vault costs.

use typst_syntax::{LinkedNode, Source, SyntaxKind};

use crate::dependencies::PathReader;
use crate::headings::{Heading, HeadingReader};
use crate::links::{Link, link_call};

/// What a Typst note's source says, each in source order.
#[derive(Debug, Default)]
pub(crate) struct NoteSource {
    pub links: Vec<Link>,
    pub headings: Vec<Heading>,
    /// The files it names by path, in `#import`, `#include`, `image("…")` and
    /// the functions that read data.
    pub paths: Vec<Link>,
    /// Those it imports, includes or embeds, as written: see
    /// [`crate::resolve_dependency`].
    pub dependencies: Vec<String>,
}

pub(crate) fn read_source(text: &str) -> NoteSource {
    let mut read = NoteSource::default();
    let mut paths = PathReader::default();
    let mut headings = HeadingReader::new(text);
    walk(text, |node| {
        if node.kind() == SyntaxKind::FuncCall {
            read.links.extend(link_call(node));
        }
        read.headings.extend(headings.heading_at(node));
        paths.visit(node);
    });
    (read.paths, read.dependencies) = paths.finish();
    read
}

/// Calls `visit` with every node of `text`'s syntax tree, in source order,
/// parents first.
pub(crate) fn walk(text: &str, mut visit: impl FnMut(&LinkedNode)) {
    // A detached source numbers its spans, so a node can be found by span.
    let source = Source::detached(text);
    let mut stack = vec![LinkedNode::new(source.root())];
    while let Some(node) = stack.pop() {
        visit(&node);
        let children = stack.len();
        stack.extend(node.children());
        stack[children..].reverse();
    }
}
