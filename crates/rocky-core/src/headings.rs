//! Headings (issue #63): what a `#heading` fragment in a link target points
//! at. A fragment matches a heading's Typst label first and its text second.

use typst_syntax::{LinkedNode, Source, SyntaxKind};

/// A heading in a note: its text, where it starts, and, when it has one, its
/// Typst label.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Heading {
    /// The heading's text, without the `=` markers or the label.
    pub text: String,
    /// Where the heading starts in the note's text — at its first `=` — as a
    /// UTF-16 code unit offset, the unit the editor positions are in. A table
    /// of contents jumps to a heading with it (issue #65).
    pub offset: usize,
    /// The heading's Typst label — the `intro` of `= Introduction <intro>`,
    /// without the angle brackets.
    pub label: Option<String>,
}

impl Heading {
    /// The form a new link to this heading should use: its label when it has
    /// one, else its text (issue #63).
    pub fn link_form(&self) -> &str {
        self.label.as_deref().unwrap_or(&self.text)
    }
}

/// Every heading in a note's `text`, in source order: each `=` heading, with
/// its text and, when it has one, its label. Headings inside comments and
/// raw text are not headings.
pub fn extract_headings(text: &str) -> Vec<Heading> {
    // A detached source numbers its spans, so a node can be found by span.
    let source = Source::detached(text);
    let mut headings = Vec::new();
    let mut stack = vec![LinkedNode::new(source.root())];
    while let Some(node) = stack.pop() {
        if node.kind() == SyntaxKind::Heading {
            let mut title = String::new();
            for child in node.children() {
                collect_text(text, &child, &mut title);
            }
            let title = title.trim().to_string();
            if !title.is_empty() {
                // A heading's label is the next node after it: the parser
                // leaves `<intro>` beside the heading, not inside it.
                let label = node
                    .next_sibling()
                    .filter(|sibling| sibling.kind() == SyntaxKind::Label)
                    .and_then(|sibling| {
                        text.get(sibling.range())
                            .unwrap_or_default()
                            .strip_prefix('<')
                            .and_then(|inner| inner.strip_suffix('>'))
                            .map(str::to_owned)
                    });
                // The offset the editor positions are in: UTF-16 code units
                // before the heading's first byte.
                let offset = text[..node.range().start].encode_utf16().count();
                headings.push(Heading {
                    text: title,
                    offset,
                    label,
                });
            }
        }
        let mut children: Vec<_> = node.children().collect();
        children.reverse();
        stack.extend(children);
    }
    headings
}

/// Appends the plain text in `node` to `out`: the text of every text node
/// inside it, in source order.
fn collect_text(text: &str, node: &LinkedNode, out: &mut String) {
    if node.kind() == SyntaxKind::Text {
        out.push_str(text.get(node.range()).unwrap_or_default());
        return;
    }
    for child in node.children() {
        collect_text(text, &child, out);
    }
}

/// The heading `fragment` points at (issue #63): first a heading whose label
/// is `fragment`, then a heading whose text is `fragment`. `None` when no
/// heading matches. Matching is exact, case included.
pub fn match_heading<'a>(headings: &'a [Heading], fragment: &str) -> Option<&'a Heading> {
    headings
        .iter()
        .find(|heading| heading.label.as_deref() == Some(fragment))
        .or_else(|| headings.iter().find(|heading| heading.text == fragment))
}
