// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

//! Partitioning: which frame items end up in which editor chunk.
//!
//! Snapshots are JSON (insta's `assert_json_snapshot!`). They pin the editor
//! ranges and geometry of every fixture, clean and recovered.

use serde::Serialize;
use typst::layout::{Abs, FrameItem};

use crate::{
    renderer::paged::{FrameItemsChunk, svg::render_svgs_by_items},
    source::DEFAULT_LINE_HEIGHT_RATIO,
    tests::{fixtures, harness},
};

#[derive(Debug, Serialize)]
struct ChunkSummary {
    range: [usize; 2],
    items: usize,
    width: f64,
    height: f64,
    x: f64,
    y: f64,
}

fn round(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

/// The first text line's baseline and the editor's baseline offset for it
/// (the text ascender plus the editor's half-leading), both in points.
fn editor_first_line(chunk: &FrameItemsChunk) -> Option<(f64, f64)> {
    chunk
        .items
        .iter()
        .filter_map(|item| match &item.item {
            FrameItem::Text(text) if !text.text.trim().is_empty() => {
                let metrics = text.font.metrics();
                let ascender = metrics.ascender.at(text.size);
                let descender = metrics.descender.at(text.size);
                let half = (Abs::pt(DEFAULT_LINE_HEIGHT_RATIO * text.size.to_pt())
                    - (ascender - descender))
                    / 2.0;

                Some((
                    item.point.y - ascender - half,
                    item.point.y,
                    ascender + half,
                ))
            }
            _ => None,
        })
        .min_by(|left, right| left.0.cmp(&right.0))
        .map(|(_, baseline, offset)| (baseline.to_pt(), offset.to_pt()))
}

fn summarize(chunks: &[FrameItemsChunk]) -> Vec<ChunkSummary> {
    chunks
        .iter()
        .map(|chunk| ChunkSummary {
            range: [chunk.range.start, chunk.range.end],
            items: chunk.items.len(),
            width: round(chunk.width),
            height: round(chunk.height),
            x: round(chunk.x_offset),
            y: round(chunk.y_offset),
        })
        .collect()
}

/// An empty list item paints its marker, but the next list's marker belongs to
/// that next item. The partitioner used to hand both markers to the empty
/// item, leaving the bullet alone above its text.
#[test]
fn empty_list_item_keeps_its_marker_separate() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let source = "+\n\n- test\n";
    let mut state = harness::state();
    let id = harness::page(&mut state, "empty_list_marker");
    let render = harness::compile(&mut state, &id, source);

    assert_eq!(render.chunks.len(), 2, "{:#?}", summarize(&render.chunks));
    assert_eq!(render.chunks[0].range, 0..1);
    assert_eq!(render.chunks[1].range, 3..9);

    let chunk_text = |chunk: &FrameItemsChunk| {
        chunk
            .items
            .iter()
            .filter_map(|item| match &item.item {
                FrameItem::Text(text) => Some(text.text.as_str()),
                _ => None,
            })
            .collect::<String>()
    };
    let first = chunk_text(&render.chunks[0]);
    let second = chunk_text(&render.chunks[1]);

    assert!(first.contains('1'), "{first:?}");
    assert!(!first.contains("test"), "{first:?}");
    assert!(second.contains("test"), "{second:?}");
    assert!(!second.contains('1'), "{second:?}");
}

/// Comments before a list paint nothing and must not take the next list's
/// marker. The same applies when the comment sits inside an empty item.
#[test]
fn comments_before_a_list_keep_the_next_marker() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let chunk_text = |chunk: &FrameItemsChunk| {
        chunk
            .items
            .iter()
            .filter_map(|item| match &item.item {
                FrameItem::Text(text) => Some(text.text.as_str()),
                _ => None,
            })
            .collect::<String>()
    };

    for (name, source) in [
        ("comment_only", "// +\n\n- test\n"),
        ("comment_between", "+\n\n// +\n\n- test\n"),
        ("item_comment", "+ // +\n\n- test\n"),
    ] {
        let mut state = harness::state();
        let id = harness::page(&mut state, name);
        let render = harness::compile(&mut state, &id, source);

        let item = render
            .chunks
            .iter()
            .find(|chunk| chunk_text(chunk).contains("test"))
            .unwrap_or_else(|| panic!("{name}: text chunk missing"));

        let text = chunk_text(item);
        assert!(text.contains('•'), "{name}: item lost its marker: {text:?}");

        for chunk in &render.chunks {
            if chunk.range == item.range {
                continue;
            }

            let other = chunk_text(chunk);
            assert!(
                !other.contains('•'),
                "{name}: marker leaked into {:?}: {other:?}",
                chunk.range,
            );
        }
    }
}

#[test]
fn clean_fixtures_render_without_diagnostics() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for fixture in fixtures::clean() {
        let mut state = harness::state();
        let id = harness::page(&mut state, &fixture.name);

        let render = harness::compile(&mut state, &id, &fixture.source);

        assert!(
            render.document.is_some(),
            "{}: clean fixture failed to render: {:#?}",
            fixture.name,
            render.diagnostics,
        );
        assert!(!render.chunks.is_empty(), "{}: no chunks", fixture.name);
        assert!(
            render.diagnostics.is_empty(),
            "{}: unexpected diagnostics: {:#?}",
            fixture.name,
            render.diagnostics,
        );
    }
}

/// Chunk ranges must stay inside the raw source and be non-empty. The tooltip
/// chunks follow the same rule.
#[test]
fn chunk_ranges_are_in_source() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for fixture in fixtures::clean().into_iter().chain(fixtures::broken()) {
        let mut state = harness::state();
        let id = harness::page(&mut state, &fixture.name);

        let render = harness::compile(&mut state, &id, &fixture.source);
        let raw_len_utf16 = fixture.source.chars().map(char::len_utf16).sum::<usize>();

        for chunk in render.chunks.iter().chain(render.tooltips.iter()) {
            assert!(
                chunk.range.start <= chunk.range.end && chunk.range.end <= raw_len_utf16,
                "{}: chunk range {:?} outside 0..{raw_len_utf16}",
                fixture.name,
                chunk.range,
            );
        }
    }
}

/// Taller neighbors pull a chunk's crop above its first text line. The editor
/// pads the first source line by that gap while editing the block, so the text
/// does not hop up when the render is replaced by source.
#[test]
fn text_top_is_the_space_above_the_first_text_line() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for (name, source) in [
        ("plain", "A plain paragraph.\n"),
        ("inline_math", "A $x^2 + y^2 = z^2$ inline.\n"),
    ] {
        let mut state = harness::state();
        let id = harness::page(&mut state, name);
        state.resize(&id, Some(600.0), None);

        let render = harness::compile(&mut state, &id, source);
        let chunk = render.chunks.first().expect("the paragraph rendered");

        let prose_top = chunk
            .items
            .iter()
            .filter_map(|item| {
                let FrameItem::Text(text) = &item.item else {
                    return None;
                };
                if item.equation.is_some() {
                    return None;
                }

                let metrics = text.font.metrics();
                let ascender = metrics.ascender.at(text.size);
                let descender = metrics.descender.at(text.size);
                let half = (Abs::pt(DEFAULT_LINE_HEIGHT_RATIO * text.size.to_pt())
                    - (ascender - descender))
                    / 2.0;

                Some((item.point.y - ascender - half).to_pt())
            })
            .reduce(f64::min)
            .expect("the chunk has prose text");
        let expected = (prose_top - chunk.y_offset).max(0.0);

        assert!(
            (chunk.text_top - expected).abs() < 0.01,
            "{name}: text_top {} does not match the prose gap {expected}",
            chunk.text_top,
        );

        if name == "plain" {
            assert!(
                chunk.text_top.abs() < 0.01,
                "plain text starts its own crop",
            );
        } else {
            assert!(
                chunk.text_top > 0.5,
                "inline math should lift the crop above the text",
            );
        }
    }
}

/// A block whose only error sits in a nested equation survives: the mark is put
/// on the expression and the block keeps rendering. Without an equation range
/// for it, recovery has nothing to scope the mark to and deletes the block
/// whole, so the list item, heading, or term item vanishes from the editor.
#[test]
fn a_block_with_nested_math_error_keeps_its_chunk() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let fixture = fixtures::get("broken", "math_in_term_and_block");
    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);

    let render = crate::renderer::paged::items::chunk_by_items(
        &id,
        &fixture.source,
        "",
        None,
        crate::source::RenderTarget::Svg,
        &mut state,
    );

    let text_of = |range: std::ops::Range<usize>| {
        fixture
            .source
            .get(range)
            .unwrap_or_default()
            .trim()
            .to_string()
    };
    let chunks: Vec<String> = render
        .chunks
        .iter()
        .map(|c| text_of(c.range.clone()))
        .collect();

    assert!(
        chunks.iter().any(|chunk| chunk.starts_with("/ Term:")),
        "the term item was deleted instead of marked: {chunks:#?}",
    );
    assert!(
        chunks.iter().any(|chunk| chunk.starts_with("#box[")),
        "the content block was deleted instead of marked: {chunks:#?}",
    );

    // The diagnostic is reported on the equation, not on the whole block, so
    // the editor underlines the identifier rather than the item.
    let marked: Vec<_> = render
        .diagnostics
        .iter()
        .filter(|d| d.message.contains("unknown variable"))
        .collect();

    assert_eq!(marked.len(), 1, "diagnostics: {:#?}", render.diagnostics);
    assert_eq!(
        fixture
            .source
            .get(marked[0].range.start..marked[0].range.end),
        Some("notdefined"),
        "diagnostic is not scoped to the identifier: {:#?}",
        marked[0],
    );
}

/// The same rule for a content block, which is the other shape where the
/// equation is not a child of the root.
#[test]
fn a_content_block_with_nested_math_error_keeps_its_chunk() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let source = String::from("Before.\n\n#box[$ notdefined $]\n\nAfter.\n");
    let mut state = harness::state();
    let id = harness::page(&mut state, "content_block_math_error");

    let render = crate::renderer::paged::items::chunk_by_items(
        &id,
        &source,
        "",
        None,
        crate::source::RenderTarget::Svg,
        &mut state,
    );

    assert!(
        render
            .chunks
            .iter()
            .any(|chunk| source[chunk.range.clone()].contains("#box[")),
        "the content block was deleted instead of marked: {:#?}",
        render.chunks,
    );
}

#[test]
fn clean_partition_snapshots() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for fixture in fixtures::clean() {
        let mut state = harness::state();
        let id = harness::page(&mut state, &fixture.name);

        let render = harness::compile(&mut state, &id, &fixture.source);

        insta::assert_json_snapshot!(
            format!("clean_{}_chunks", fixture.name),
            summarize(&render.chunks),
        );
    }
}

#[test]
fn broken_partition_snapshots() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for fixture in fixtures::broken() {
        let mut state = harness::state();
        let id = harness::page(&mut state, &fixture.name);

        let render = harness::compile(&mut state, &id, &fixture.source);

        assert!(
            render.document.is_some(),
            "{}: recovery left the page without a document: {:#?}",
            fixture.name,
            render.diagnostics,
        );

        insta::assert_json_snapshot!(
            format!("broken_{}_chunks", fixture.name),
            summarize(&render.chunks),
        );
        insta::assert_json_snapshot!(
            format!("broken_{}_diagnostics", fixture.name),
            render.diagnostics,
        );
    }
}

/// A generated decoration with no span of its own (the underline from
/// `#show link:underline`) must stay in the chunk of the text it decorates,
/// not leak into the next inline item, where it would be drawn outside the
/// frame and clipped.
#[test]
fn link_underline_stays_with_its_item() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let source = "- #link(\"https://example.com\")[one]\n- two\n";
    let mut state = harness::state();
    let id = harness::page(&mut state, "link_underline");
    state.resize(&id, Some(600.0), None);

    let render = render_svgs_by_items(&id, source, "#show link: underline\n", None, &mut state);
    assert!(render.frames.len() >= 2, "expected two item chunks");

    let underlined = |svg: &str| svg.contains("stroke-width=\"0.8\"");

    let link = render
        .frames
        .iter()
        .find(|frame| frame.range.start == 0)
        .expect("link chunk missing");
    assert!(
        underlined(&link.render.svg),
        "link underline missing from its own chunk",
    );

    for frame in render.frames.iter().filter(|frame| frame.range.start != 0) {
        assert!(
            !underlined(&frame.render.svg),
            "link underline leaked into {:?}",
            frame.range,
        );
    }
}

/// The app draws a link's underline by the font size and width of its text,
/// whatever the note does to its lines.
#[test]
fn text_beside_a_link_has_its_size_and_width() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let source = "#set par(leading: 2em)\n\n#link(\"Ideas\")[#text(size: 20pt)[big]] #box(clip: true)[in]\n\nNo links.\n";
    let mut state = harness::state();
    let id = harness::page(&mut state, "link_sizes");
    state.resize(&id, Some(600.0), None);

    let render = render_svgs_by_items(&id, source, "", None, &mut state);
    let svgs: Vec<&str> = render
        .frames
        .iter()
        .map(|frame| frame.render.svg.as_str())
        .collect();

    // 0.6 em each for `b` and `g`, and 0.4 em for `i`.
    assert!(svgs[0].contains("data-size=\"20.000\" data-width=\"32.000\""));
    assert!(svgs[0].contains("data-size=\"16.000\""));
    assert!(!svgs[1].contains("data-size"));
}

/// List markers are generated text with no span of their own. Each one must
/// land in its own item's chunk, or the first item renders without a bullet.
#[test]
fn list_markers_stay_with_their_items() {
    use typst::layout::FrameItem;

    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let source = "test\n\n- one\n- two \n";
    let mut state = harness::state();
    let id = harness::page(&mut state, "list_markers");
    state.resize(&id, Some(600.0), None);

    let render = chunk_by_items(&id, source, "", None, RenderTarget::Svg, &mut state);

    let texts = |chunk: &FrameItemsChunk| {
        chunk
            .items
            .iter()
            .filter_map(|item| match &item.item {
                FrameItem::Text(text) => Some(text.text.to_string()),
                _ => None,
            })
            .collect::<Vec<_>>()
    };

    let first = render
        .chunks
        .iter()
        .find(|chunk| chunk.range.start == 6)
        .expect("first item chunk missing");
    let first_texts = texts(first);
    assert!(
        first_texts.iter().any(|text| text == "•"),
        "first item lost its marker: {first_texts:?}",
    );
    assert!(
        first_texts.iter().any(|text| text == "one"),
        "first item lost its text: {first_texts:?}",
    );
    assert!(
        !first_texts.iter().any(|text| text == "- one"),
        "list marker parsed as plain text: {first_texts:?}",
    );
}

/// A comment on the item's line is parsed as a separate top-level node. It
/// must not become the block's kind: without the item's `inline` and
/// `list_item` flags, the marker deferred from the previous item is not
/// prepended to this chunk and lands in the next paragraph instead.
#[test]
fn list_marker_survives_a_trailing_comment() {
    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for (name, source) in [
        (
            "line_comment",
            "before\n\n- one\n- two // comment\n\nafter\n",
        ),
        (
            "block_comment",
            "before\n\n- one\n- two /* comment */\n\nafter\n",
        ),
    ] {
        let mut state = harness::state();
        let id = harness::page(&mut state, name);
        state.resize(&id, Some(600.0), None);

        let render = chunk_by_items(&id, source, "", None, RenderTarget::Svg, &mut state);

        let texts = |chunk: &FrameItemsChunk| {
            chunk
                .items
                .iter()
                .filter_map(|item| match &item.item {
                    FrameItem::Text(text) => Some(text.text.to_string()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };

        let two = render
            .chunks
            .iter()
            .find(|chunk| source[chunk.range.clone()].starts_with("- two"))
            .expect("second item chunk missing");

        assert!(two.list_item, "{name}: item lost its list flag");

        let two_texts = texts(two);
        assert!(
            two_texts.iter().any(|text| text == "•"),
            "{name}: item lost its marker: {two_texts:?}",
        );
        assert!(
            two_texts.iter().any(|text| text == "two"),
            "{name}: item lost its text: {two_texts:?}",
        );

        let after = render
            .chunks
            .iter()
            .find(|chunk| source[chunk.range.clone()].starts_with("after"))
            .expect("trailing paragraph missing");
        let after_texts = texts(after);

        assert!(
            !after_texts.iter().any(|text| text == "•"),
            "{name}: marker leaked into the paragraph: {after_texts:?}",
        );
    }
}

/// A list item whose only content is generated has no frame item whose span
/// sits inside the item: `#page-link` takes the text from a JSON file,
/// and that glyph span points into another file. The title is not the
/// previous block's source either, so the item must still get a chunk of its
/// own with its marker and rendered title instead of leaving them in `before`.
#[test]
fn page_link_item_keeps_its_own_chunk() {
    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for (name, source) in [
        ("page_link_only", "before\n\n- #page-link(\"target\")\n"),
        (
            "page_link_between",
            "before\n\n- #page-link(\"target\")\n\nafter\n",
        ),
    ] {
        let mut state = harness::state();
        let id = harness::page(&mut state, name);
        state.resize(&id, Some(600.0), None);

        // Typbase's `#typbase.page-link` came from its stdlib. Rocky has none,
        // so an imported helper of the same shape stands in for it: the title
        // comes from a JSON file, not from the item's own source.
        let lib = state.create_file_id("/lib/links.typ");
        state.insert_source(
            &lib,
            String::from(
                "#let page-link(id) = {\n  let meta = json(\"/meta/\" + id + \".json\")\n  link(id)[#meta.title]\n}\n",
            ),
        );
        let meta = state.create_file_id("/meta/target.json");
        state.insert_file(&meta, br#"{"title":"Target"}"#.to_vec());
        let prelude = "#import \"/lib/links.typ\": page-link\n";

        let render = chunk_by_items(&id, source, prelude, None, RenderTarget::Svg, &mut state);

        let texts = |chunk: &FrameItemsChunk| {
            chunk
                .items
                .iter()
                .filter_map(|item| match &item.item {
                    FrameItem::Text(text) => Some(text.text.to_string()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };

        let item = render
            .chunks
            .iter()
            .find(|chunk| source[chunk.range.clone()].starts_with("- #page-link"))
            .expect("list item chunk missing");

        assert!(item.list_item, "{name}: item lost its list flag");

        let item_texts = texts(item);
        assert!(
            item_texts.iter().any(|text| text == "•"),
            "{name}: item lost its marker: {item_texts:?}",
        );
        assert!(
            item_texts.iter().any(|text| text == "Target"),
            "{name}: item lost its title: {item_texts:?}",
        );

        for chunk in &render.chunks {
            if chunk.range == item.range {
                continue;
            }

            let other = texts(chunk);
            assert!(
                !other.iter().any(|text| text == "•" || text == "Target"),
                "{name}: item content leaked into {:?}: {other:?}",
                chunk.range,
            );
        }
    }
}

/// The editor stacks chunk widgets by height and never reads their page
/// offsets, so the compiled spacing between two items only reaches the screen
/// when the upper item's chunk includes it. Without that, `list(spacing:)`
/// changes nothing visible.
#[test]
fn list_items_own_the_compiled_gap() {
    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let source = "- one\n- two\n- three\n";
    let mut state = harness::state();
    let id = harness::page(&mut state, "list_gap");
    state.resize(&id, Some(600.0), None);

    let tight = chunk_by_items(&id, source, "", None, RenderTarget::Svg, &mut state);
    assert_eq!(tight.chunks.len(), 3, "expected one chunk per item");

    for (chunk, next) in tight.chunks.iter().zip(tight.chunks.iter().skip(1)) {
        assert!(chunk.list_item, "item chunk lost its list flag");
        assert!(
            (chunk.y_offset + chunk.height - next.y_offset).abs() < 0.01,
            "chunk {:?} ends at {} but the next starts at {}",
            chunk.range,
            chunk.y_offset + chunk.height,
            next.y_offset,
        );
    }

    // The prelude takes the rule instead of the page source so the first
    // item's chunk is not the one a leading structural block receives.
    let loose = chunk_by_items(
        &id,
        source,
        "#set list(spacing: 1.5em)\n",
        None,
        RenderTarget::Svg,
        &mut state,
    );

    assert_eq!(loose.chunks.len(), 3, "expected one chunk per item");
    assert!(
        loose.chunks[0].height > tight.chunks[0].height + 1.0,
        "list(spacing:) did not grow the item chunk: {} vs {}",
        loose.chunks[0].height,
        tight.chunks[0].height,
    );

    // Content after the list must not stretch the last item: the trailing gap
    // belongs to the boundary, and a taller item widget would cover the space
    // before the next block.
    let followed = chunk_by_items(
        &id,
        "- one\n- two\n- three\ntext\n",
        "",
        None,
        RenderTarget::Svg,
        &mut state,
    );

    assert_eq!(followed.chunks.len(), 4, "expected the trailing paragraph");
    assert!(
        (followed.chunks[2].height - tight.chunks[2].height).abs() < 0.01,
        "the last item grew over the gap to the paragraph: {} vs {}",
        followed.chunks[2].height,
        tight.chunks[2].height,
    );
}

/// A list item is copied unwrapped, so without the line-box crop its chunk
/// starts at the glyph. The editor draws the source text on the line
/// baseline, so the crop starts at the editor's line top instead.
#[test]
fn list_item_chunks_start_at_the_editor_line_top() {
    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "list_line_box");
    state.resize(&id, Some(600.0), None);

    let render = chunk_by_items(
        &id,
        "- one\n- two\n- three\n",
        "",
        None,
        RenderTarget::Svg,
        &mut state,
    );

    for chunk in &render.chunks {
        assert!(chunk.list_item);

        let (baseline, offset) = editor_first_line(chunk).expect("item text");

        assert!(
            (baseline - chunk.y_offset - offset).abs() < 0.01,
            "chunk {:?} puts its baseline at {} but the editor line box puts it at {}",
            chunk.range,
            baseline - chunk.y_offset,
            offset,
        );
    }
}

/// A wrapped text block crops to its block box, the invisible 0pt-stroke
/// wrapper. The editor's line box (ascender plus half-leading) is above that,
/// so the crop moves up and the rendered text lands on the source baseline.
#[test]
fn paragraph_chunks_start_at_the_editor_line_top() {
    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "paragraph_line_box");
    state.resize(&id, Some(600.0), None);

    let render = chunk_by_items(&id, "hello\n", "", None, RenderTarget::Svg, &mut state);

    assert_eq!(render.chunks.len(), 1, "expected one paragraph chunk");

    let (baseline, offset) = editor_first_line(&render.chunks[0]).expect("paragraph text");

    assert!(
        (baseline - render.chunks[0].y_offset - offset).abs() < 0.01,
        "paragraph baseline offset is {} but the editor line box puts it at {}",
        baseline - render.chunks[0].y_offset,
        offset,
    );
}

/// A single-line chunk crops to exactly one editor line box, the heading's
/// CSS line box included. Without the bottom half-leading, a heading's source
/// line is taller than its render, and the pane below it shifts on entry.
#[test]
fn heading_chunks_fill_the_editor_line_box() {
    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "heading_line_box");
    state.resize(&id, Some(600.0), None);

    let render = chunk_by_items(&id, "= Heading\n", "", None, RenderTarget::Svg, &mut state);

    assert_eq!(render.chunks.len(), 1, "expected one heading chunk");

    let chunk = &render.chunks[0];
    let (baseline, offset) = editor_first_line(chunk).expect("heading text");

    assert!(
        (baseline - chunk.y_offset - offset).abs() < 0.01,
        "heading baseline offset is {} but the editor line box puts it at {}",
        baseline - chunk.y_offset,
        offset,
    );

    let size = chunk
        .items
        .iter()
        .find_map(|item| match &item.item {
            FrameItem::Text(text) if !text.text.trim().is_empty() => Some(text.size.to_pt()),
            _ => None,
        })
        .expect("heading text");

    assert!(
        (chunk.height - DEFAULT_LINE_HEIGHT_RATIO * size).abs() < 0.01,
        "heading chunk is {} tall, expected the {} line box",
        chunk.height,
        DEFAULT_LINE_HEIGHT_RATIO * size,
    );
}

/// The editor line box does not apply to a block equation: its crop stays on
/// the equation's own box so math spacing does not change.
#[test]
fn equation_chunks_keep_their_own_box() {
    use crate::{renderer::paged::items::chunk_by_items, source::RenderTarget};

    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "equation_box");
    state.resize(&id, Some(600.0), None);

    let render = chunk_by_items(
        &id,
        "$ a + b = c $\n",
        "",
        None,
        RenderTarget::Svg,
        &mut state,
    );

    assert_eq!(render.chunks.len(), 1, "expected one equation chunk");
    assert!(
        render.chunks[0].y_offset.abs() < 0.01,
        "equation crop moved to the editor line top: {}",
        render.chunks[0].y_offset,
    );
}

/// The editor's syntax-highlight field rewrites the world's raw source in the
/// transaction, before the plugin's compile microtask. That must not make the
/// sync reuse the previous text: the stale blocks have the old ranges, and a
/// replace decoration built from them hides the text that followed the block.
#[test]
fn highlight_between_compiles_keeps_frame_ranges_current() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let mut state = harness::state();
    let id = harness::page(&mut state, "highlight_ranges");
    state.resize(&id, Some(600.0), None);

    let first = "One.\n";
    let second = "One.\n\nTwo.\n";

    let first_render = render_svgs_by_items(&id, first, "", None, &mut state);
    assert_eq!(
        first_render.frames.len(),
        1,
        "first text should make one chunk",
    );

    // Exactly what `TypstState::highlight` does on every keystroke.
    let _ = state.highlight(&id, second);

    let second_render = render_svgs_by_items(&id, second, "", None, &mut state);

    assert_eq!(
        second_render.frames.len(),
        2,
        "the second compile served the first text's chunks: {:?}",
        second_render
            .frames
            .iter()
            .map(|frame| frame.range.clone())
            .collect::<Vec<_>>(),
    );
    assert!(
        second_render.frames[1].range.start >= first.len(),
        "the second chunk starts inside the first text: {:?}",
        second_render.frames[1].range,
    );
}
