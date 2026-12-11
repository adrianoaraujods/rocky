// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b: the
// `#typbase.section` and notebook-cell passes are removed (ADR-0017).

//! Syntax-level passes shared by search and the editor.
//!
//! [`flatten_document`] turns Typst markup into plain text per block with a
//! byte map back to the raw source, so FTS hits land in the editor. The
//! heading, equation and code-span passes report UTF-16 ranges, ready for
//! CodeMirror.

use serde::{Deserialize, Serialize};
use tsify::Tsify;
use typst_syntax::{LinkedNode, SyntaxKind, ast::Expr};

/// One flattened source block. `map[i]` is the raw byte offset of plain byte
/// `i`. FTS offsets in `plain` translate through it to editor positions.
#[derive(Tsify, Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct FlattenedBlock {
    pub kind: String,
    pub plain: String,
    pub range_start: usize,
    pub range_end: usize,
    pub map: Vec<u32>,
}

/// A top-level heading for the page outline. Ranges are UTF-16 offsets into
/// the raw source, so they are editor positions.
#[derive(Tsify, Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct HeadingSpan {
    /// 1 through 6, from the number of `=` markers.
    pub level: u8,
    /// Heading text with markup markers removed.
    pub title: String,
    /// UTF-16 range of the whole heading line.
    pub from: usize,
    pub to: usize,
}

/// One math equation, in UTF-16 offsets into the raw source.
#[derive(Tsify, Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct EquationSpan {
    pub from: usize,
    pub to: usize,
}

/// One code expression embedded with `#`, in UTF-16 offsets into the raw
/// source. The editor sets these ranges in a monospaced face.
#[derive(Tsify, Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct CodeSpan {
    pub from: usize,
    pub to: usize,
}

/// Flattens a whole document into per-block plain text.
pub fn flatten_document(text: &str) -> Vec<FlattenedBlock> {
    let root = typst_syntax::parse(text);
    flatten_document_root(&root, text)
}

/// `flatten_document` over a tree the caller already has.
pub fn flatten_document_root(root: &typst_syntax::SyntaxNode, text: &str) -> Vec<FlattenedBlock> {
    let linked = LinkedNode::new(root);
    let children: Vec<LinkedNode> = linked.children().collect();

    let mut out = Vec::new();
    let mut run: Vec<LinkedNode> = Vec::new();

    // Inline markup splits prose across several top-level nodes (Text/"Strong"
    // etc), so gather a run of flow nodes into one paragraph block. Block
    // starts (headings, list items, raw, math) each get their own block.
    for child in &children {
        match child.kind() {
            SyntaxKind::Heading
            | SyntaxKind::ListItem
            | SyntaxKind::EnumItem
            | SyntaxKind::TermItem
            | SyntaxKind::Raw
            | SyntaxKind::Equation
            | SyntaxKind::Math => {
                emit_run(&mut run, &mut out, text, "paragraph");
                emit_node(child, &mut out, text);
            }
            SyntaxKind::Parbreak => {
                emit_run(&mut run, &mut out, text, "paragraph");
            }
            _ => run.push(child.clone()),
        }
    }
    emit_run(&mut run, &mut out, text, "paragraph");

    out
}

fn emit_run(run: &mut Vec<LinkedNode>, out: &mut Vec<FlattenedBlock>, text: &str, kind: &str) {
    if run.is_empty() {
        return;
    }

    let first = run.first().unwrap();
    let last = run.last().unwrap();
    let range = first.range().start..last.range().end;

    let mut plain = String::new();
    let mut map = Vec::new();
    for node in run.drain(..) {
        flatten_node(&node, text, &mut plain, &mut map);
    }
    push_block(out, kind.to_string(), plain, map, range, text);
}

fn emit_node(node: &LinkedNode, out: &mut Vec<FlattenedBlock>, text: &str) {
    let kind = block_kind(node.kind());
    let range = node.range();
    let mut plain = String::new();
    let mut map = Vec::new();
    flatten_node(node, text, &mut plain, &mut map);
    push_block(out, kind, plain, map, range, text);
}

fn push_block(
    out: &mut Vec<FlattenedBlock>,
    kind: String,
    plain: String,
    map: Vec<u32>,
    range: std::ops::Range<usize>,
    _text: &str,
) {
    if plain.trim().is_empty() {
        return;
    }

    // Trim keeps the map aligned: drop the same window from both.
    let leading = plain.len() - plain.trim_start().len();
    let trailing = plain.len() - plain.trim_end().len();
    let plain = plain.trim().to_string();
    let map = if leading == 0 && trailing == 0 {
        map
    } else {
        let end = map.len() - trailing.min(map.len());
        map[leading.min(map.len())..end].to_vec()
    };

    out.push(FlattenedBlock {
        kind,
        plain,
        range_start: range.start,
        range_end: range.end,
        map,
    });
}

fn block_kind(kind: SyntaxKind) -> String {
    match kind {
        SyntaxKind::Heading => "heading",
        SyntaxKind::ListItem | SyntaxKind::EnumItem | SyntaxKind::TermItem => "list",
        SyntaxKind::Raw => "raw",
        SyntaxKind::Equation | SyntaxKind::Math => "math",
        _ => "other",
    }
    .to_string()
}

/// Recursively collects leaf text, skipping markup markers. Plain bytes and
/// raw byte offsets stay in lockstep.
fn flatten_node(node: &LinkedNode, src: &str, plain: &mut String, map: &mut Vec<u32>) {
    match node.kind() {
        SyntaxKind::Text
        | SyntaxKind::Code
        | SyntaxKind::Space
        | SyntaxKind::Linebreak
        | SyntaxKind::MathIdent
        | SyntaxKind::MathText
        | SyntaxKind::Str => {
            let range = node.range();
            let Some(chunk) = src.get(range.clone()) else {
                return;
            };

            if chunk == "\n" {
                plain.push(' ');
                map.push(range.start as u32);
            } else {
                plain.push_str(chunk);
                map.extend(range.clone().map(|offset| offset as u32));
            }
        }
        _ => {
            for child in node.children() {
                flatten_node(&child, src, plain, map);
            }
        }
    }
}

/// Finds every top-level heading for the outline. Titles have markup markers
/// stripped and labels skipped. One UTF-16 pass over the source converts every
/// range together, so a long note does not rescan the text per heading.
pub fn extract_headings(text: &str) -> Vec<HeadingSpan> {
    let root = typst_syntax::parse(text);
    extract_headings_root(&root, text)
}

/// `extract_headings` over a tree the caller already has.
pub fn extract_headings_root(root: &typst_syntax::SyntaxNode, text: &str) -> Vec<HeadingSpan> {
    let linked = LinkedNode::new(root);
    let mut found: Vec<(u8, String, std::ops::Range<usize>)> = Vec::new();

    for node in linked.children() {
        if node.kind() != SyntaxKind::Heading {
            continue;
        }

        let range = node.range();
        let level = text[range.clone()]
            .bytes()
            .take_while(|byte| *byte == b'=')
            .count()
            .clamp(1, 6) as u8;

        let mut plain = String::new();
        let mut map = Vec::new();
        for child in node.children() {
            // `<label>` is not part of the heading text.
            if child.kind() == SyntaxKind::Label {
                continue;
            }
            flatten_node(&child, text, &mut plain, &mut map);
        }

        let title = plain.trim().to_string();
        if title.is_empty() {
            continue;
        }

        found.push((level, title, range));
    }

    let bytes: Vec<usize> = found
        .iter()
        .flat_map(|(_, _, range)| [range.start, range.end])
        .collect();
    let utf16 = utf16_offsets(text, &bytes);

    found
        .into_iter()
        .enumerate()
        .map(|(index, (level, title, _))| HeadingSpan {
            level,
            title,
            from: utf16[index * 2],
            to: utf16[index * 2 + 1],
        })
        .collect()
}

/// Every equation in the source, nested ones folded into their outer equation.
/// The editor uses these ranges to set math in a monospaced face. One UTF-16
/// pass converts all ranges together.
pub fn extract_equations(text: &str) -> Vec<EquationSpan> {
    let root = typst_syntax::parse(text);
    extract_equations_root(&root, text)
}

/// `extract_equations` over a tree the caller already has.
pub fn extract_equations_root(root: &typst_syntax::SyntaxNode, text: &str) -> Vec<EquationSpan> {
    // Cheap out before walking: most notes have no math at all.
    if !text.as_bytes().contains(&b'$') {
        return Vec::new();
    }

    let mut ranges = Vec::new();
    let mut stack = vec![LinkedNode::new(root)];

    while let Some(node) = stack.pop() {
        if node.kind() == SyntaxKind::Equation {
            ranges.push(node.range());
            continue;
        }
        stack.extend(node.children());
    }

    ranges.sort_by_key(|range| range.start);
    let bytes: Vec<usize> = ranges
        .iter()
        .flat_map(|range| [range.start, range.end])
        .collect();
    let utf16 = utf16_offsets(text, &bytes);

    ranges
        .into_iter()
        .enumerate()
        .map(|(index, _)| EquationSpan {
            from: utf16[index * 2],
            to: utf16[index * 2 + 1],
        })
        .collect()
}

/// Every code expression embedded with `#`, nested ones folded into their
/// outer expression. The editor uses these ranges to set scripting in a
/// monospaced face while prose beside it keeps the workspace text font.
pub fn extract_code_spans(text: &str) -> Vec<CodeSpan> {
    let root = typst_syntax::parse(text);
    extract_code_spans_root(&root, text)
}

/// `extract_code_spans` over a tree the caller already has.
pub fn extract_code_spans_root(root: &typst_syntax::SyntaxNode, text: &str) -> Vec<CodeSpan> {
    // Cheap out before walking: most notes have no scripting at all.
    if !text.as_bytes().contains(&b'#') {
        return Vec::new();
    }

    let mut ranges = Vec::new();
    let mut stack = vec![LinkedNode::new(root)];

    while let Some(node) = stack.pop() {
        if node.kind() == SyntaxKind::Hash {
            if let Some(range) = embedded_code_range(&node) {
                ranges.push(range);
            }
            continue;
        }
        stack.extend(node.children());
    }

    ranges.sort_by_key(|range| range.start);

    let mut folded: Vec<std::ops::Range<usize>> = Vec::new();
    for range in ranges {
        if let Some(last) = folded.last_mut() {
            if range.start <= last.end {
                last.end = last.end.max(range.end);
                continue;
            }
        }
        folded.push(range);
    }

    let bytes: Vec<usize> = folded
        .iter()
        .flat_map(|range| [range.start, range.end])
        .collect();
    let utf16 = utf16_offsets(text, &bytes);

    folded
        .into_iter()
        .enumerate()
        .map(|(index, _)| CodeSpan {
            from: utf16[index * 2],
            to: utf16[index * 2 + 1],
        })
        .collect()
}

/// Range covered by the expression after a `#`, with a directly following
/// semicolon when the statement has one.
fn embedded_code_range(hash: &LinkedNode) -> Option<std::ops::Range<usize>> {
    let expr = hash.next_sibling()?;
    if !expr.cast::<Expr>()?.hash() {
        return None;
    }

    let mut end = expr.range().end;
    if let Some(next) = expr.next_sibling()
        && next.kind() == SyntaxKind::Semicolon
        && next.range().start == end
    {
        end = next.range().end;
    }

    Some(hash.range().start..end)
}

/// Maps sorted byte offsets to UTF-16 offsets. Offsets must sit on char
/// boundaries, which line boundaries always do.
/// Ranges feed CodeMirror positions.
pub(crate) fn utf16_offsets(text: &str, bytes: &[usize]) -> Vec<usize> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut cursor = 0;
    let mut utf16 = 0;

    for &byte in bytes {
        while cursor < byte {
            let Some(ch) = text[cursor..].chars().next() else {
                break;
            };
            cursor += ch.len_utf8();
            utf16 += ch.len_utf16();
        }
        out.push(utf16);
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn flattens_headings_and_paragraphs() {
        let blocks = flatten_document("= Title\n\nHello *world* today.\n\n- one\n- two\n");
        assert!(blocks.len() >= 3);
        assert_eq!(blocks[0].kind, "heading");
        assert!(blocks[0].plain.contains("Title"));
        assert_eq!(blocks[1].kind, "paragraph");
        assert!(blocks[1].plain.contains("Hello world today."));
        // The map must stay in-sync with the plain string.
        for block in &blocks {
            assert_eq!(
                block.plain.len(),
                block.map.len(),
                "map length for {:?}",
                block
            );
        }
    }

    #[test]
    fn flatten_keeps_raw_and_math() {
        let blocks = flatten_document("```rs\nfn main() {}\n```\n\n$x^2 + 1$\n");
        let kinds: Vec<&str> = blocks.iter().map(|b| b.kind.as_str()).collect();
        assert!(kinds.contains(&"raw"));
        assert!(kinds.contains(&"math"));
    }
}
