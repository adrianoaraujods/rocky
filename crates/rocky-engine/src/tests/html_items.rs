// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

use crate::{
    renderer::html::items::{HtmlItemKind, chunk_by_html_items},
    tests::harness,
};

fn render(
    text: &str,
) -> (
    crate::renderer::html::items::HtmlItemsRender,
    crate::state::TypstState,
) {
    let mut state = harness::state();
    let id = harness::page(&mut state, "html_items");
    state.insert_source(&id, text.to_string());
    let render = chunk_by_html_items(&id, text, "", None, true, None, &mut state);
    (render, state)
}

#[test]
fn framed_table_keeps_paged_text_metrics() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "Before.\n\n#html.frame[#table(columns: 2, inset: 20pt, [Alpha], [Beta], [Gamma], [Delta])]\n\nAfter.\n";

    let mut state = harness::state();
    let id = harness::page(&mut state, "html_frame_table");
    let _ = state.resize(&id, Some(420.0), None);
    state.insert_source(&id, text.to_string());

    let html = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    let html_frame = html
        .frames
        .iter()
        .find(|frame| frame.render.kind == HtmlItemKind::Frame)
        .expect("the explicit html.frame did not produce a frame");
    let html_height = viewbox_height(&html_frame.render.html).expect("frame has no viewBox");

    let svg = harness::compile_svg(&mut state, &id, text);
    let table_at = text.find("#table").unwrap();
    let svg_frame = svg
        .frames
        .iter()
        .find(|frame| frame.range.contains(&table_at))
        .expect("the table block did not produce an SVG frame");
    let svg_height = viewbox_height(&svg_frame.render.svg).expect("SVG has no viewBox");

    // The frame body uses the paged text edges, so cell padding around the
    // table's content has the same height as the SVG renderer's. Without
    // them the row line box is cap-height to baseline, about 20pt shorter on
    // this table.
    assert!(
        (html_height - svg_height).abs() <= 1.5,
        "html frame height {html_height}, svg frame height {svg_height}"
    );
}

fn viewbox_height(svg: &str) -> Option<f64> {
    let view_box = svg.split("viewBox=\"").nth(1)?.split('"').next()?;

    view_box.split_whitespace().nth(3)?.parse().ok()
}

#[test]
fn renders_flow_items_with_source_segments() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "Hello *world*.\n\nSecond line of the paragraph.\nThird line.\n\n= Heading\n\n- one\n- two\n\n$ x + y $\n\n#text(fill: blue)[blue]\n";
    let (render, _state) = render(text);

    assert_eq!(render.frames.len(), 7, "{:#?}", render.diagnostics);
    assert!(render.paged_fallback.is_none());
    assert!(render.fallbacks.is_empty());

    // A paragraph's two source lines are one item, and the heading's marker is
    // part of its range.
    assert_eq!(render.frames[0].range, 0..14);
    assert_eq!(render.frames[1].range, 16..57);
    assert_eq!(render.frames[2].range, 59..68);

    assert!(render.frames[0].render.html.contains("<p>"));
    assert!(render.frames[0].render.html.contains("<strong>"));
    assert!(render.frames[2].render.html.contains("<h2>"));
    assert!(
        render.frames[3]
            .render
            .html
            .contains("<ul class=\"tb-html-list\"><li>")
    );
    assert!(render.frames[5].render.html.contains("<math"));
    assert!(render.frames[6].render.html.contains("color: #0074d9"));
    assert!(render.frames[0].render.segments.len() >= 3);

    // The display equation covers its own source and produces a MathML
    // tooltip for the caret, not an SVG overlay.
    assert_eq!(render.tooltips.len(), 1);
    assert_eq!(render.tooltips[0].range, 83..92);
    assert!(render.tooltips[0].html.contains("<math"));
}

#[test]
fn frames_content_html_dropped() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "html_items_frame");
    let _ = state.resize(&id, Some(420.0), None);
    let text = "Before.\n\n#rect(width: 10pt, height: 10pt)\n\nAfter.\n";
    state.insert_source(&id, text.to_string());

    let render = chunk_by_html_items(&id, text, "", None, false, None, &mut state);

    assert!(render.paged_fallback.is_none(), "{:#?}", render.diagnostics);
    assert_eq!(render.frames.len(), 3);
    assert_eq!(render.frames[0].render.kind, HtmlItemKind::Html);
    assert_eq!(render.frames[1].render.kind, HtmlItemKind::Frame);
    assert_eq!(render.frames[2].render.kind, HtmlItemKind::Html);
    assert!(render.frames[1].render.html.contains("viewBox=\"0 0 420"));
    assert_eq!(render.fallbacks.len(), 1);
    assert!(render.diagnostics.is_empty());
}

#[test]
fn emits_block_and_code_styles() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "#block(fill: orange, inset: 8pt, radius: 4pt)[Boxed]\n\n```typ\nlet x = 1\n```\n";
    let (render, _state) = render(text);

    assert!(
        render
            .frames
            .iter()
            .any(|frame| frame.render.html.contains("background-color")),
        "{:#?}",
        render.frames
    );
    assert!(
        render
            .frames
            .iter()
            .any(|frame| frame.render.html.contains("<pre"))
    );
}

#[test]
fn known_hashes_skip_markup_but_keep_segments() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "Hello.\n\nSecond paragraph.\n";
    let mut state = harness::state();
    let id = harness::page(&mut state, "html_items_known");
    state.insert_source(&id, text.to_string());

    let first = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    let hashes = first.frames.iter().map(|frame| frame.render.hash).collect();
    let second = chunk_by_html_items(&id, text, "", None, false, Some(hashes), &mut state);

    assert_eq!(second.frames.len(), first.frames.len());
    for frame in &second.frames {
        assert!(frame.render.html.is_empty());
        assert!(!frame.render.segments.is_empty());
    }
}

#[test]
fn recovers_incomplete_html() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for text in [
        "Before.\n\n$ x + y\n\nAfter.\n",
        "Before.\n\n```typ\nlet x = 1\n\nAfter.\n",
        "Before.\n\n#text(fill: red)[unclosed\n\nAfter.\n",
    ] {
        let (render, _state) = render(text);
        assert!(
            render.paged_fallback.is_none(),
            "fallback for {text:?}: {:?}",
            render.diagnostics
        );
        assert!(
            !render.frames.is_empty(),
            "no frames for {text:?}: {:?}",
            render.diagnostics
        );
    }
}

#[test]
fn framed_items_follow_the_pane_width() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "html_items_width");
    let text = "#rect(width: 10pt, height: 10pt)\n";
    state.insert_source(&id, text.to_string());

    let _ = state.resize(&id, Some(420.0), None);
    let first = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    let first_frame = first
        .frames
        .iter()
        .find(|frame| frame.render.kind == HtmlItemKind::Frame)
        .expect("no frame at 420");
    assert!(first_frame.render.html.contains("viewBox=\"0 0 420"));

    let _ = state.resize(&id, Some(520.0), None);
    let second = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    let second_frame = second
        .frames
        .iter()
        .find(|frame| frame.render.kind == HtmlItemKind::Frame)
        .expect("no frame at 520");
    assert!(second_frame.render.html.contains("viewBox=\"0 0 520"));
}

#[test]
fn ordered_list_items_keep_their_numbers() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "+ one\n+ two\n";
    let (render, _state) = render(text);
    assert_eq!(render.frames.len(), 2);
    assert!(
        render.frames[0]
            .render
            .html
            .contains("<ol class=\"tb-html-list\" start=\"1\">")
    );
    assert!(
        render.frames[1]
            .render
            .html
            .contains("<ol class=\"tb-html-list\" start=\"2\">")
    );
}

#[test]
fn footnotes_fall_back_to_paged() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "Text #footnote[Note text] after.\n\nSecond paragraph.\n";
    let (render, _state) = render(text);
    assert!(render.paged_fallback.is_some());
    assert!(render.frames.is_empty());
}

#[test]
fn table_is_one_item() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "#table(columns: 2, [a], [b], [1], [2])\n";
    let (render, _state) = render(text);
    assert_eq!(render.frames.len(), 1);
    assert!(render.frames[0].render.html.contains("<table"));
    assert!(render.frames[0].range.end >= 36);
}

#[test]
fn embedded_page_gets_an_item() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let target = state.create_source_id("notes/target.typ");
    state.insert_source(&target, String::from("= Linked target\n"));

    let id = harness::page(&mut state, "html_items_embed");
    // Typbase embedded through its `#typbase.embed` stdlib function. Rocky has
    // no stdlib, so a local function of the same shape stands in for it. A
    // bare `#include` statement does not get an item yet.
    let text = "#let embed(path) = include path\n= Embed source\n\nA paragraph.\n\n#embed(\"/notes/target.typ\")\n";
    state.insert_source(&id, text.to_string());

    let render = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    for frame in &render.frames {
        eprintln!("range {:?} {}", frame.range, frame.render.html);
    }
    eprintln!(
        "paged: {:?} diagnostics: {:#?}",
        render.paged_fallback, render.diagnostics
    );
    assert!(render.frames.len() >= 3, "{:#?}", render.frames);
}

#[test]
fn generated_list_items_stay_together() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "html_for_loop_list");
    let text = "Before.\n\n#for i in range(3) [\n  - item #i\n]\n\nAfter.\n\nSecond after.\n";
    state.insert_source(&id, text.to_string());

    let render = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    assert_eq!(render.frames.len(), 4, "{:#?}", render.frames);
    assert_eq!(render.frames[1].range, 9..43);
    assert_eq!(render.frames[1].render.html.matches("<li>").count(), 3);
    assert_eq!(render.frames[2].range, 45..51);
    assert_eq!(render.frames[3].range, 53..66);
}

#[test]
fn generated_paragraphs_do_not_steal_following_blocks() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "html_for_loop_pars");
    let text = "Before.\n\n#for i in range(2) [\n  Paragraph #i.\n]\n\nAfter.\n";
    state.insert_source(&id, text.to_string());

    let render = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    assert_eq!(render.frames.len(), 3, "{:#?}", render.frames);
    assert_eq!(render.frames[1].range, 9..47);
    assert_eq!(render.frames[2].range, 49..55);
    assert!(render.frames[2].render.html.contains("After"));
}

#[test]
fn display_siblings_of_one_source_line_form_one_item() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    // A display equation with text on both sides compiles to three block
    // siblings that share one source line. They must render together.
    let text = "a $ sum $ b\n";
    let (render, _state) = render(text);

    assert_eq!(render.frames.len(), 1, "{:#?}", render.frames);
    let frame = &render.frames[0];
    assert_eq!(frame.range, 0..11);
    assert!(frame.render.html.contains(">a</span>"));
    assert!(frame.render.html.contains("<math"));
    assert!(frame.render.html.contains(">b</span>"));
}

#[test]
fn split_lines_keeps_one_item_per_source_line() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "First line.\nSecond line.\n";
    let mut state = harness::state();
    let id = harness::page(&mut state, "html_split_lines");
    state.insert_source(&id, text.to_string());

    let render = crate::renderer::html::items::chunk_by_html_items_with_layout(
        &id,
        text,
        "",
        None,
        false,
        None,
        crate::source::SynthLayout::Blocks,
        &mut state,
    );

    assert_eq!(render.frames.len(), 2, "{:#?}", render.frames);
    assert_eq!(render.frames[0].range, 0..11);
    assert_eq!(render.frames[1].range, 12..24);
}

#[test]
fn heading_weight_survives_the_host_reset() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    // Without the app's heading show rule, Typst's own heading weight applies.
    // The host CSS resets h1-h6 to inherit, so the run must carry the weight.
    let mut state = harness::state();
    let id = harness::page(&mut state, "html_heading_weight");
    state.set_document_style(false);
    let text = "= Heading\n\nBody text.\n";
    state.insert_source(&id, text.to_string());

    let render = chunk_by_html_items(&id, text, "", None, false, None, &mut state);
    let heading = render
        .frames
        .iter()
        .find(|frame| frame.render.html.contains("<h"))
        .expect("heading frame");
    assert!(
        heading.render.html.contains("font-weight: 700"),
        "{}",
        heading.render.html
    );
}

#[test]
fn code_text_maps_to_offsets_inside_the_block() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "```typ\nlet x = 1 + 2\n```\n";
    let (render, _state) = render(text);
    let code = &render.frames[0];

    assert!(code.render.segments.iter().all(|segment| segment.exact));
    assert_eq!(code.render.segments.first().unwrap().range, 7..12);
    assert_eq!(code.render.segments.last().unwrap().range, 19..20);
}

#[test]
fn math_tokens_carry_their_own_source_ranges() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "Inline $x + y$ here.\n";
    let (render, _state) = render(text);
    let ranges = render.frames[0]
        .render
        .segments
        .iter()
        .map(|segment| segment.range.clone())
        .collect::<Vec<_>>();

    assert!(ranges.contains(&(8..9)), "{ranges:?}");
    assert!(ranges.contains(&(10..11)), "{ranges:?}");
    assert!(ranges.contains(&(12..13)), "{ranges:?}");
}

#[test]
fn document_html_frames_unsupported_blocks() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "html_frame_export");
    let text = "Before.\n\n#rect(width: 20pt, height: 10pt, fill: red)\n\nAfter.\n";
    state.insert_source(&id, text.to_string());

    let result = crate::source::sync_source_state_with_layout(
        &id,
        text,
        "",
        crate::source::RenderTarget::Html,
        crate::source::SynthLayout::Source,
        &mut state,
    );
    let mut ctx = state.render_context(&id).unwrap();
    let (document, diagnostics) = crate::renderer::html::document::render_html_ctx_with_options(
        &mut ctx,
        &result.blocks,
        true,
    );
    let html = document.expect("framed document did not produce HTML");

    assert!(html.contains("<svg"), "{html}");
    assert!(html.contains("Before."), "{html}");
    assert!(html.contains("After."), "{html}");
    assert!(
        !diagnostics.iter().any(|diagnostic| {
            diagnostic
                .message
                .contains("was ignored during HTML export")
        }),
        "{diagnostics:#?}"
    );
}

#[test]
fn unknown_math_identifier_keeps_the_equation() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "Before.\n\n$ notdefined + 1 $\n\nAfter.\n";
    let (render, _state) = render(text);
    let math = render
        .frames
        .iter()
        .find(|frame| frame.render.html.contains("<math"))
        .expect("math block was removed");

    assert!(math.render.html.contains("<mtext"), "{}", math.render.html);
    assert!(
        math.render.html.contains("data-tb-error"),
        "{}",
        math.render.html
    );
    assert!(
        render
            .diagnostics
            .iter()
            .any(|diagnostic| diagnostic.message.contains("unknown variable")),
        "{:#?}",
        render.diagnostics
    );
}

#[test]
fn block_styled_emphasis_splits_into_two_items() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = "_M_\n\n_SPHINX OF BLACK QUARTZ JUDGE MY VOW_\n";
    let (render, _state) = render(text);

    assert_eq!(render.frames.len(), 2, "{:#?}", render.frames);
    assert!(render.frames[0].render.html.contains("M"));
    assert!(render.frames[1].render.html.contains("SPHINX"));
}

#[test]
fn host_block_keeps_fallback_frames() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "html_host_frame");
    state.insert_source(&id, "#rect(width: 10pt, height: 10pt)\n".to_string());
    let _ = state.resize(&id, Some(420.0), None);

    let render = crate::renderer::html::items::chunk_by_html_items_with_layout(
        &id,
        "#rect(width: 10pt, height: 10pt)\n",
        "",
        None,
        false,
        None,
        crate::source::SynthLayout::Blocks,
        &mut state,
    );

    assert_eq!(render.frames.len(), 1, "{:#?}", render.frames);
    assert_eq!(render.frames[0].render.kind, HtmlItemKind::Frame);
    assert!(!render.frames[0].render.html.contains("data-tb-host"));
    assert!(
        render.frames[0]
            .render
            .html
            .contains("viewBox=\"0 0 420 10\""),
        "{}",
        render.frames[0].render.html
    );
}

/// A definition used by an unsupported construct must stay outside the
/// fallback frame. Wrapping the definition in `#block` would scope it and
/// leave later uses resolving the math symbol instead.
#[test]
fn structural_definition_stays_outside_fallback() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = r#"#let smash(body, side: center) = math.display(
  box(width: 0pt, align(
    side.inv(),
    box(width: float.inf * 1pt, $ script(body) $))
  )
)
#let marker(x) = [CUSTOM]

$ integral_smash(a+b)^smash(x+y) $

$ marker(x) $
"#;
    let first = text.find("$ integral_smash(a+b)").expect("first equation");
    let second = text.find("$ marker(x)").expect("second equation");
    let (render, _state) = render(text);

    assert!(render.paged_fallback.is_none(), "{:?}", render.diagnostics);

    let first_frame = render
        .frames
        .iter()
        .find(|frame| frame.range.start <= first && frame.range.end > first)
        .expect("first equation frame");
    assert_eq!(first_frame.range.start, first, "{:#?}", render.frames);
    assert_eq!(first_frame.render.kind, HtmlItemKind::Frame);

    let second_frame = render
        .frames
        .iter()
        .find(|frame| frame.range.start <= second && frame.range.end > second)
        .expect("second equation frame");
    assert_eq!(second_frame.render.kind, HtmlItemKind::Html);
    assert!(
        second_frame.render.html.contains("CUSTOM"),
        "the later equation did not see the definition:\n{}",
        second_frame.render.html
    );
    assert!(
        second_frame.render.html.contains("<math"),
        "{}",
        second_frame.render.html
    );
}

/// Document HTML attributes a warning in a definition to the next content
/// block, so the definition keeps its scope and the page keeps its output.
#[test]
fn document_html_does_not_frame_structural_blocks() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let text = r#"#let smash(body, side: center) = math.display(
  box(width: 0pt, align(
    side.inv(),
    box(width: float.inf * 1pt, $ script(body) $))
  )
)

$ integral_smash(a+b)^smash(x+y) $

$ integral_smash(c+d)^smash(u+v) $
"#;
    let mut state = harness::state();
    let id = harness::page(&mut state, "document_structural_fallback");
    let result = crate::source::sync_source_state_with_layout(
        &id,
        text,
        "",
        crate::source::RenderTarget::Html,
        crate::source::SynthLayout::Source,
        &mut state,
    );
    let mut ctx = state.render_context(&id).unwrap();
    let (document, diagnostics) = crate::renderer::html::document::render_html_ctx_with_options(
        &mut ctx,
        &result.blocks,
        true,
    );
    let html = document.expect("framed document did not produce HTML");

    assert!(html.contains("<svg"), "{html}");
    assert!(
        !html.contains('\u{2A33}'),
        "the custom smash did not shadow the math symbol:\n{html}"
    );
    assert!(
        !diagnostics.iter().any(|diagnostic| {
            diagnostic
                .message
                .contains("was ignored during HTML export")
        }),
        "{diagnostics:#?}"
    );
}

#[test]
fn block_targets_never_frame_structural_blocks() {
    let blocks = vec![
        crate::renderer::html::items::BlockRange {
            range: 0..10,
            structural: true,
        },
        crate::renderer::html::items::BlockRange {
            range: 11..20,
            structural: false,
        },
    ];

    let targets = crate::renderer::html::items::block_targets(&[2..5], &blocks, &[]);
    assert_eq!(targets.ranges, vec![11..20]);
    assert!(!targets.unframeable);

    let targets = crate::renderer::html::items::block_targets(&[2..5], &blocks[..1], &[]);
    assert!(targets.ranges.is_empty());
    assert!(targets.unframeable);
}
