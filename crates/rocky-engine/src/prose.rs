//! The prose of a note: the text its reader reads, without code, maths, links'
//! targets, labels, comments or markup. The editor checks its spelling.

use typst_syntax::{SyntaxKind, SyntaxNode};

use crate::flatten::{CodeSpan, utf16_offsets};

/// The ranges of prose in `text`, in order, in UTF-16 offsets. A word is in one
/// range, with its apostrophes. `root` is the tree of `text`.
pub(crate) fn extract_prose(root: &SyntaxNode, text: &str) -> Vec<CodeSpan> {
    let mut bounds: Vec<usize> = Vec::new();
    // The nodes left to visit, each with its place and whether markup holds it:
    // raw text has text nodes too.
    let mut stack = vec![(root, 0, false)];
    while let Some((node, start, in_markup)) = stack.pop() {
        let end = start + node.len();
        if in_markup
            && matches!(
                node.kind(),
                SyntaxKind::Text | SyntaxKind::SmartQuote | SyntaxKind::Space
            )
        {
            if bounds.last() == Some(&start) {
                bounds.pop();
            } else {
                bounds.push(start);
            }
            bounds.push(end);
            continue;
        }
        let is_markup = node.kind() == SyntaxKind::Markup;
        let mut at = end;
        for child in node.children().rev() {
            at -= child.len();
            stack.push((child, at, is_markup));
        }
    }
    utf16_offsets(text, &bounds)
        .as_chunks()
        .0
        .iter()
        .map(|&[from, to]| CodeSpan { from, to })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The words of each range, those of blank ones left out.
    fn prose(text: &str) -> Vec<String> {
        let units: Vec<u16> = text.encode_utf16().collect();
        extract_prose(&typst_syntax::parse(text), text)
            .into_iter()
            .map(|span| String::from_utf16(&units[span.from..span.to]).unwrap())
            .map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
            .collect()
    }

    #[test]
    fn a_word_is_whole_with_its_accents_apostrophes_and_hyphens() {
        assert_eq!(
            prose("😀 Um copo d'água, não um guarda-chuva."),
            ["😀 Um copo d'água, não um guarda-chuva."]
        );
    }

    #[test]
    fn markup_is_read_and_its_marks_are_not() {
        assert_eq!(
            prose("= A title <label>\n\nSome *bold* text\n- an item\n/ Term: what it is\n"),
            [
                "A title",
                "Some",
                "bold",
                "text",
                "an item",
                "Term",
                "what it is"
            ]
        );
    }

    #[test]
    fn code_maths_links_labels_and_comments_are_left_out() {
        let text = "/* ---\ntitle: Tytle\n--- */\n#import \"modul.typ\": *\n#let naem = \"valeu\"\n\
            See https://exampel.com @referense `raww` $ alhpa $ // commnet\n\
            ```rust\nfn mian() {}\n```\n";
        assert_eq!(prose(text), ["See"]);
    }

    #[test]
    fn content_in_code_is_read() {
        assert_eq!(
            prose("#link(\"https://exampel.com\")[the site] and #text(fill: red)[some *more*]"),
            ["the site", "and", "some", "more"]
        );
    }
}
