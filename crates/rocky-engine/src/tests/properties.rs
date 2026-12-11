// Added by Rocky (not from Typbase).

//! Properties (ADR-0020): before compiling, the engine treats a note's
//! leading `/*---` … `---*/` header as a comment whatever its YAML holds, and
//! byte positions stay unchanged.

use crate::{bindings::TypstDiagnosticSeverity, tests::harness};

/// The number of UTF-16 units in `text`, the space chunk ranges use.
fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

fn rendered_after_header(header: &str, body: &str) {
    let text = format!("{header}\n{body}");
    let mut state = harness::state();
    let id = harness::page(&mut state, "properties");

    let render = harness::compile(&mut state, &id, &text);

    let errors: Vec<_> = render
        .diagnostics
        .iter()
        .filter(|diagnostic| matches!(diagnostic.severity, TypstDiagnosticSeverity::Error))
        .collect();
    assert!(errors.is_empty(), "{header:?}: {errors:#?}");
    let body_start = utf16_len(header) + 1;
    assert!(!render.chunks.is_empty(), "{header:?}: nothing rendered");
    for chunk in &render.chunks {
        assert!(
            chunk.range.start >= body_start,
            "{header:?}: a frame covers the header: {:?}",
            chunk.range
        );
    }
    // The body's last block, the paragraph, is a frame of its own.
    let last = render.chunks.last().unwrap();
    assert_eq!(last.range.end, utf16_len(text.trim_end()), "{header:?}");
}

#[test]
fn the_header_is_a_comment_whatever_its_yaml_holds() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for header in [
        "/*---\ntitle: Ideas\ntags: [work]\n---*/",
        // A nested comment opener would swallow the note in plain Typst.
        "/*---\nglob: src/*.typ\n---*/",
        // So would a closer, ending the comment early.
        "/*---\nnote: a */ b $ #x\n---*/",
        // Multi-byte text before the body keeps positions in step.
        "/*---\ntitle: Ideias é ótimo 🎉\n---*/",
        // Invalid YAML is still a header.
        "/*---\ntags: [work\n---*/",
    ] {
        rendered_after_header(header, "= Heading\n\nSome *text* and $x^2$.\n");
    }
}
