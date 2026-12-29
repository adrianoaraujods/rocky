//! Reads everything the index wants from a Typst note in one parse: its links,
//! headings, and the files it names by path. Parsing is most of what opening a vault costs.

use typst_syntax::{LinkedNode, SyntaxKind, parse};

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

/// `None` when it is nested too deeply to be read.
pub(crate) fn read_source(text: &str) -> Option<NoteSource> {
    let mut read = NoteSource::default();
    let mut paths = PathReader::default();
    let mut headings = HeadingReader::new(text);
    let is_read = walk(text, |node| {
        if node.kind() == SyntaxKind::FuncCall {
            read.links.extend(link_call(node));
        }
        read.headings.extend(headings.heading_at(node));
        paths.visit(node);
    });
    (read.paths, read.dependencies) = paths.finish();
    is_read.then_some(read)
}

/// Calls `visit` with every node of `text`'s syntax tree, in source order,
/// parents first. With none, and false, when there is no room for a tree as
/// deep as this one may be.
///
/// Typst's parser allows 256 things in each other, but `1 + 1 + …` and
/// `a.b.c…` are as deep as they are long, and its tree is let go of by a call
/// in a call for each. A few thousand of them would end the whole app.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn walk(text: &str, visit: impl FnMut(&LinkedNode) + Send) -> bool {
    /// As deep as any thread has room for.
    const SHALLOW: usize = 2_000;
    /// The stack that a level may take, which is several times what it does.
    const LEVEL: usize = if cfg!(debug_assertions) { 4096 } else { 1024 };
    const LARGEST_STACK: usize = 1 << 30;
    /// The longest chain that a large note may have: far less than there is
    /// room for, as [`longest_chain`] can be wrong.
    const LONGEST_CHAIN: usize = 20_000;
    let depth = deepest(text);
    if depth <= SHALLOW {
        walk_here(text, visit);
        return true;
    }
    // Only what is used of it takes memory.
    let mut stack = (depth * LEVEL).max(1 << 22);
    // Megabytes of numbers have a million marks and are not deep.
    if stack > LARGEST_STACK && longest_chain(text) <= LONGEST_CHAIN {
        stack = LARGEST_STACK;
    }
    std::thread::scope(|scope| {
        let thread = std::thread::Builder::new().stack_size(stack);
        let walking = (stack <= LARGEST_STACK)
            .then(|| thread.spawn_scoped(scope, || walk_here(text, visit)))
            .and_then(Result::ok);
        match walking.map(std::thread::ScopedJoinHandle::join) {
            Some(Ok(())) => true,
            Some(Err(panic)) => std::panic::resume_unwind(panic),
            None => false,
        }
    })
}

/// There are no threads here, and so no more stack.
#[cfg(target_arch = "wasm32")]
pub(crate) fn walk(text: &str, visit: impl FnMut(&LinkedNode)) -> bool {
    /// What there is room for, with some to spare.
    const DEEPEST: usize = 1_000;
    let is_shallow = longest_chain(text) <= DEEPEST;
    if is_shallow {
        walk_here(text, visit);
    }
    is_shallow
}

fn walk_here(text: &str, mut visit: impl FnMut(&LinkedNode)) {
    let root = parse(text);
    let mut stack = vec![LinkedNode::new(&root)];
    while let Some(node) = stack.pop() {
        visit(&node);
        let children = stack.len();
        stack.extend(node.children());
        stack[children..].reverse();
    }
}

/// The deepest that the tree of `text` could be, beyond what the parser allows
/// by itself: how much it has that can go on from what is before it.
#[cfg(not(target_arch = "wasm32"))]
fn deepest(text: &str) -> usize {
    let bytes = text.as_bytes();
    (0..bytes.len()).filter(|at| goes_on(bytes, *at)).count()
}

/// How deep the tree of `text` is about, going by the longest chain in it: one
/// ends at a comma or a semicolon, and mostly with its line. It does not know
/// of strings and comments, so that a bracket in one can mislead it.
fn longest_chain(text: &str) -> usize {
    let bytes = text.as_bytes();
    // What each bracket, or the `$` of an equation, is in, and how long the
    // chain there is.
    let mut open: Vec<(u8, usize)> = vec![(b'\n', 0)];
    let (mut depth, mut deepest) = (0, 0);
    let mut at = 0;
    while at < bytes.len() {
        let byte = bytes[at];
        let Some((bracket, chain)) = open.last_mut() else {
            break;
        };
        let line_ends = || {
            let next = bytes[at + 1..].iter().find(|next| !b" \t\r".contains(next));
            match *bracket {
                b'(' => false,
                b'$' => next == Some(&b'\n'),
                _ => !has_to_go_on(&bytes[..at]) && !starts_with_dot(&bytes[at + 1..]),
            }
        };
        let ends = matches!(byte, b',' | b';') || (byte == b'\n' && line_ends());
        let closes = matches!(byte, b')' | b']' | b'}') || (byte == b'$' && *bracket == b'$');
        if ends || closes {
            depth -= std::mem::take(chain);
        } else if goes_on(bytes, at) {
            *chain += 1;
            depth += 1;
            deepest = deepest.max(depth);
        }
        if closes {
            if open.len() > 1 {
                open.pop();
            }
        } else if matches!(byte, b'(' | b'[' | b'{' | b'$') {
            open.push((byte, 0));
        }
        // An escape is no bracket.
        at += if byte == b'\\' { 2 } else { 1 };
    }
    deepest
}

/// Whether `line`, up to its end, ends in an operator.
fn has_to_go_on(line: &[u8]) -> bool {
    let line = line.trim_ascii_end();
    let word = line
        .iter()
        .rev()
        .take_while(|byte| byte.is_ascii_alphabetic());
    let word = &line[line.len() - word.count()..];
    matches!(word, b"in" | b"not" | b"and" | b"or")
        || line.last().is_some_and(|byte| b"+-*/=<>".contains(byte))
}

/// Whether `rest`, from a line's start, goes on with a field of what is before.
fn starts_with_dot(rest: &[u8]) -> bool {
    rest.iter().find(|byte| !byte.is_ascii_whitespace()) == Some(&b'.')
}

/// Whether the character at `at` can make what is before it a part of
/// something: a call, a field, an operator or a word that is one.
fn goes_on(bytes: &[u8], at: usize) -> bool {
    match bytes[at] {
        b'i' | b'n' | b'o' | b'a' => {
            let is_word = |at: usize| bytes.get(at).is_some_and(u8::is_ascii_alphanumeric);
            let mut words = ["in", "not", "or", "and"].into_iter();
            words.any(|word| bytes[at..].starts_with(word.as_bytes()) && !is_word(at + word.len()))
                && !(at > 0 && is_word(at - 1))
        }
        byte => b"([.+-*/=<>_^'!".contains(&byte),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chain_is_as_long_as_what_goes_on() {
        let long = 500;
        for part in [".b", "(b)", " + b", " +\n b", "\n .b", " and\n b", "[b]"] {
            let chain = part.repeat(long);
            for text in [format!("#{{ a{chain} }}"), format!("#(a{chain})")] {
                assert!(longest_chain(&text) >= long, "{text:.40}");
            }
        }
        assert!(longest_chain(&format!("$ a{} $", "\n + b".repeat(long))) >= long);
        for flat in [
            "(1.25, -3.5),\n",
            "#let a = b.c + 1\n",
            "Costs $5. And more/less.\n\n",
            "- a. \\(b\n",
        ] {
            assert!(longest_chain(&flat.repeat(long)) < 20, "{flat}");
        }
    }
}
