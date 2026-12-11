// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

//! Synth building: block discovery, wrapping, and equation ranges.

use crate::{
    source::{RenderTarget, SynthLayout, sync_source_state, sync_source_state_with_layout},
    tests::{fixtures, harness},
};

#[test]
fn plain_source_wraps_paragraphs() {
    let fixture = fixtures::get("clean", "plain");
    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);

    let result = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);
    let synth = harness::render_text(&state, &id);

    assert!(!result.blocks.is_empty(), "no blocks discovered");
    assert!(
        synth.contains("Hello, *world*."),
        "raw text missing from synth:\n{synth}",
    );
    assert!(
        synth.contains("#block(stroke:0pt,width:100%)["),
        "paragraph was not wrapped:\n{synth}",
    );
    assert_eq!(result.equation_ranges.len(), 0);
}

#[test]
fn equations_are_recorded_with_dollar_bounds() {
    let fixture = fixtures::get("clean", "math_inline");
    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);

    let result = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);

    assert_eq!(result.equation_ranges.len(), 2);

    for range in &result.equation_ranges {
        let text = &fixture.source[range.clone()];
        assert!(
            text.starts_with('$') && text.ends_with('$'),
            "equation range does not cover delimiters: {text:?}",
        );
    }
}

/// A keystroke used to parse the same bytes up to four times: the editor's
/// highlight field, the delimiter repair, the repaired synth, and the pristine
/// synth. They share one tree now, so a cached tree is keyed on its text and has
/// to describe the text it was asked for, never the one before it.
#[test]
fn the_shared_parse_always_matches_its_text() {
    let fixture = fixtures::get("clean", "math_nested");
    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);

    let context = state.source_context_map.get_mut(&id).unwrap();

    // The tree the highlight pass leaves behind must not leak into the passes
    // that follow it on a different text. `len` counts the bytes the tree
    // covers, and the two texts here differ in length.
    let first_len = context.parse_cached(&fixture.source).len();
    let other = context.parse_cached("Before.\n");
    assert_ne!(
        other.len(),
        first_len,
        "the cached tree was reused for other text"
    );
    assert_eq!(
        context.parse_cached(&fixture.source).len(),
        first_len,
        "asking again for the first text returned the tree of the second",
    );
}

/// Math reaches the error-recovery pass through these ranges, and recovery
/// falls back to deleting the whole block when it cannot find one. An equation
/// nested in a list item, heading, term item, or content block is not a
/// top-level child, so a walk that stopped at the root missed it and the block
/// around it disappeared instead of showing the error in red.
#[test]
fn nested_equations_are_recorded_with_dollar_bounds() {
    let fixture = fixtures::get("clean", "math_nested");
    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);

    let result = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);

    let found: Vec<&str> = result
        .equation_ranges
        .iter()
        .map(|range| &fixture.source[range.clone()])
        .collect();

    // The heading, two list items, a term item, a content block, and the
    // equation with a nested introspectable element.
    assert_eq!(result.equation_ranges.len(), 6, "found {found:#?}");
    assert!(
        found
            .iter()
            .all(|text| text.starts_with('$') && text.ends_with('$')),
        "a nested range does not cover its delimiters: {found:#?}",
    );
    assert!(
        found.iter().any(|text| text.contains("E = m c^2")),
        "heading equation missing: {found:#?}",
    );
    assert!(
        found.iter().any(|text| text.contains("mat(1, 2; 3, 4)")),
        "list item equation missing: {found:#?}",
    );
    assert!(
        found.iter().any(|text| text.contains("#strong[beta]")),
        "equation with a nested introspectable element missing: {found:#?}",
    );
}

#[test]
fn structural_nodes_pass_through_unwrapped() {
    let fixture = fixtures::get("clean", "structure");
    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);

    let _ = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);
    let synth = harness::render_text(&state, &id);

    assert!(
        synth.contains("#set par(justify: true)"),
        "set rule was rewritten:\n{synth}",
    );
    assert!(
        synth.contains("#let x = 1"),
        "let binding was rewritten:\n{synth}",
    );
    assert!(
        !synth.contains("#block(stroke:0pt,width:100%)[#let x"),
        "let binding was wrapped as a block:\n{synth}",
    );
}

/// A synth built twice from the same raw text must be byte-identical. This is
/// the property recovery-free rendering relies on.
#[test]
fn synth_is_deterministic() {
    for fixture in fixtures::clean() {
        let mut state = harness::state();
        let id = harness::page(&mut state, &fixture.name);

        let _ = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);
        let first = harness::render_text(&state, &id);

        let _ = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);
        let second = harness::render_text(&state, &id);

        assert_eq!(
            first, second,
            "{}: synth drifted between calls",
            fixture.name
        );
    }
}

/// A compile that repeats the same raw text and prelude skips the synth build
/// and restores the pristine render source, so recovery starts clean.
#[test]
fn unchanged_input_restores_the_pristine_render_source() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "early_out");
    let text = "$ notdefined + 1 $\n";

    let _ = sync_source_state(&id, text, "", RenderTarget::Svg, &mut state);
    let pristine = harness::render_text(&state, &id);

    let render = harness::compile(&mut state, &id, text);
    assert!(render.document.is_some());
    assert!(
        !state
            .source_context_map
            .get(&id)
            .unwrap()
            .marked_raw_ranges
            .is_empty(),
        "fixture did not mark anything",
    );
    assert_ne!(
        harness::render_text(&state, &id),
        pristine,
        "recovery did not rewrite the render source",
    );

    // A sync with the same raw text and prelude restores the pristine render
    // source, so the next compile starts from a clean slate.
    let _ = sync_source_state(&id, text, "", RenderTarget::Svg, &mut state);

    assert_eq!(
        harness::render_text(&state, &id),
        pristine,
        "the early-out did not restore the pristine render source",
    );
    assert!(
        state
            .source_context_map
            .get(&id)
            .unwrap()
            .marked_raw_ranges
            .is_empty(),
        "the early-out did not clear the marks",
    );
}

/// The editor's syntax-highlight field runs in the transaction, before the
/// plugin's compile microtask, and rewrites the world's raw source. The sync
/// cache keys on its own input text, not on that source, or every compile
/// after an edit serves the previous text's blocks and render source.
#[test]
fn highlight_between_syncs_does_not_hit_the_early_out() {
    let mut state = harness::state();
    let id = harness::page(&mut state, "highlight_cache");

    let first = "Alpha.\n";
    let second = "Alpha, plus a new line of text.\n";

    let _ = sync_source_state(&id, first, "", RenderTarget::Svg, &mut state);
    let first_synth = harness::render_text(&state, &id);

    // Exactly what `TypstState::highlight` does on every keystroke.
    let _ = state.highlight(&id, second);

    let result = sync_source_state(&id, second, "", RenderTarget::Svg, &mut state);
    let second_synth = harness::render_text(&state, &id);

    assert_ne!(
        first_synth, second_synth,
        "the second sync reused the first text's synth",
    );
    assert!(
        second_synth.contains("plus a new line of text"),
        "the synth does not contain the new text:\n{second_synth}",
    );
    assert_eq!(result.blocks.len(), 1);
    assert_eq!(
        result.blocks[0].range.end,
        second.len() - 1,
        "block range still describes the old text",
    );
}

/// The prelude includes the pane width, theme, fonts, and text size, so any of
/// those changing must rebuild instead of hitting the early-out.
#[test]
fn prelude_changes_rebuild_the_synth() {
    let mut state = harness::state();
    let id = harness::page(&mut state, "prelude_change");

    let _ = sync_source_state(&id, "Hello.\n", "", RenderTarget::Svg, &mut state);
    let before = harness::render_text(&state, &id);

    let _ = sync_source_state(
        &id,
        "Hello.\n",
        "#set text(size: 8pt)\n",
        RenderTarget::Svg,
        &mut state,
    );
    let after = harness::render_text(&state, &id);
    assert_ne!(before, after, "a caller prelude change was cached");

    state.resize(&id, Some(400.0), None);
    let _ = sync_source_state(&id, "Hello.\n", "", RenderTarget::Svg, &mut state);
    assert_ne!(
        harness::render_text(&state, &id),
        after,
        "a pane width change was cached",
    );
}

/// Blank source lines open a paragraph break through the block wrappers, not
/// through generated vertical space: every top-level block gets the wrapper's
/// own `above`/`below`, so gaps do not change with what a block contains.
#[test]
fn blank_lines_add_no_generated_spacing() {
    let mut state = harness::state();
    let id = harness::page(&mut state, "synth_blank_lines");

    let _ = sync_source_state(
        &id,
        "First.\n\nSecond.\n\n\n\nThird.\n",
        "",
        RenderTarget::Svg,
        &mut state,
    );
    let result = harness::render_text(&state, &id);

    assert!(
        !result.contains("#v("),
        "blank lines generated vertical space:\n{result}",
    );
    assert_eq!(
        result.matches("#block(stroke:0pt,width:100%)[").count(),
        3,
        "blank lines merged blocks instead of separating them:\n{result}",
    );
    assert!(
        result.contains("]\n#block(stroke:0pt,width:100%)["),
        "blocks are not separated by newlines:\n{result}",
    );

    let _ = sync_source_state(
        &id,
        "Line one\nline two\n",
        "",
        RenderTarget::Svg,
        &mut state,
    );
    let single = harness::render_text(&state, &id);

    assert!(
        !single.contains("#v("),
        "single line break became vertical space:\n{single}",
    );

    let _ = sync_source_state(&id, "\n\n\nFirst.\n", "", RenderTarget::Svg, &mut state);
    let leading = harness::render_text(&state, &id);

    assert!(
        !leading.contains("#v("),
        "leading blank lines added space before the first block:\n{leading}",
    );
}

/// Document output compiles the source as written. The wrapper spacing that
/// the editor needs would otherwise add a block gap between every source line.
#[test]
fn source_layout_keeps_the_source_as_written() {
    let mut state = harness::state();
    let id = harness::page(&mut state, "source_layout");
    let text = "First line\nsecond line.\n\nSecond paragraph.\n";

    let result = sync_source_state_with_layout(
        &id,
        text,
        "",
        RenderTarget::Html,
        SynthLayout::Source,
        &mut state,
    );
    let render = harness::render_text(&state, &id);

    assert!(
        !render.contains("#block(stroke:0pt,width:100%)["),
        "source layout wrapped a line:\n{render}",
    );
    assert!(
        render.ends_with(text),
        "source layout changed the source:\n{render}",
    );
    assert_eq!(result.blocks.len(), 3, "block discovery changed");
}

/// The HTML export that publishing uses keeps Typst's paragraph structure.
/// The wrapped layout turned every source line into its own div.
#[test]
fn source_layout_renders_natural_paragraphs() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "source_layout_html");
    let text = "First line\nsecond line.\n\nSecond paragraph.\n";

    let result = sync_source_state_with_layout(
        &id,
        text,
        "",
        RenderTarget::Html,
        SynthLayout::Source,
        &mut state,
    );
    let mut ctx = state.render_context(&id).unwrap();
    let (document, diagnostics) =
        crate::renderer::html::document::render_html_ctx(&mut ctx, &result.blocks);
    let html = document.expect("source layout did not produce HTML");

    assert!(
        diagnostics.is_empty(),
        "unexpected diagnostics: {diagnostics:?}"
    );
    assert_eq!(
        html.matches("<p>").count(),
        2,
        "paragraphs were split:\n{html}"
    );
}

/// Turning the document style off keeps the theme, text, fonts, and syntax
/// theme, and drops the decorative rules.
#[test]
fn plain_document_style_omits_decorations() {
    let mut state = harness::state();
    let id = harness::page(&mut state, "plain_style");

    let styled = state.prelude(&id, RenderTarget::Svg);
    assert!(styled.contains("#show heading"));
    assert!(styled.contains("#show link"));
    assert!(styled.contains("#show raw.where(block:true)"));

    state.set_document_style(false);
    let plain = state.prelude(&id, RenderTarget::Svg);
    assert!(!plain.contains("#show heading"));
    // The `rocky:` link-chip rule is functional, not decorative, so it stays;
    // the decorative link colour and underline go.
    assert!(!plain.contains("#show link:set text(fill:theme.accent)"));
    assert!(!plain.contains("underline("));
    assert!(!plain.contains("#show raw.where(block:true)"));
    assert!(plain.contains("#set text("));
    assert!(plain.contains("#set raw("));
}

/// The HTML target has to keep Typst's `<blockquote>` element. The paged
/// layout styles a quote as a bordered block, which would otherwise become a
/// plain div in the website output.
#[test]
fn html_quotes_keep_the_blockquote_element() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    state.set_inputs("render".into(), "html".into());
    let id = harness::page(&mut state, "source_layout_quote");
    let text = "#quote(block: true, attribution: [Plato])[A quote.]\n";

    let result = sync_source_state_with_layout(
        &id,
        text,
        "",
        RenderTarget::Html,
        SynthLayout::Source,
        &mut state,
    );
    let mut ctx = state.render_context(&id).unwrap();
    let (document, diagnostics) =
        crate::renderer::html::document::render_html_ctx(&mut ctx, &result.blocks);
    let html = document.expect("quote did not produce HTML");

    assert!(
        diagnostics.is_empty(),
        "unexpected diagnostics: {diagnostics:?}"
    );
    assert!(
        html.contains("<blockquote>"),
        "quote lost its element:\n{html}"
    );
    assert!(
        html.contains("quote-attribution"),
        "attribution missing:\n{html}"
    );
}
