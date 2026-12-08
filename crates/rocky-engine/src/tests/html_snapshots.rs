//! HTML item snapshots.
//!
//! These pin the flow-item boundaries, source mappings, rendered markup, and
//! fallback decisions for the same fixtures the paged renderer snapshots. The
//! suite uses the editor's default block layout, so host wrappers and package
//! ranges are part of the result.

use serde::Serialize;

use crate::{
    bindings::TypstDiagnostic,
    renderer::html::items::{
        HtmlFallback, HtmlItemKind, HtmlItemsRender, chunk_by_html_items_with_layout,
    },
    source::SynthLayout,
    tests::{fixtures, harness},
};

#[derive(Debug, Serialize)]
struct SegmentSummary {
    segment: u32,
    range: [usize; 2],
    exact: bool,
}

#[derive(Debug, Serialize)]
struct ItemSummary {
    range: [usize; 2],
    kind: HtmlItemKind,
    inline: bool,
    html: String,
    segments: Vec<SegmentSummary>,
}

#[derive(Debug, Serialize)]
struct RenderSummary {
    items: Vec<ItemSummary>,
    fallbacks: Vec<HtmlFallback>,
    paged_fallback: Option<String>,
    diagnostics: Vec<TypstDiagnostic>,
}

fn summarize(render: HtmlItemsRender) -> RenderSummary {
    RenderSummary {
        items: render
            .frames
            .into_iter()
            .map(|frame| {
                ItemSummary {
                    range: [frame.range.start, frame.range.end],
                    kind: frame.render.kind,
                    inline: frame.render.inline,
                    html: frame.render.html,
                    segments: frame
                        .render
                        .segments
                        .into_iter()
                        .map(|segment| {
                            SegmentSummary {
                                segment: segment.segment,
                                range: [segment.range.start, segment.range.end],
                                exact: segment.exact,
                            }
                        })
                        .collect(),
                }
            })
            .collect(),
        fallbacks: render.fallbacks,
        paged_fallback: render.paged_fallback,
        diagnostics: render.diagnostics,
    }
}

fn render_html_fixture(fixture: &fixtures::Fixture) -> RenderSummary {
    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);
    state.insert_source(&id, fixture.source.clone());
    let _ = state.resize(&id, Some(600.0), None);

    summarize(chunk_by_html_items_with_layout(
        &id,
        &fixture.source,
        "",
        None,
        true,
        None,
        SynthLayout::Blocks,
        &mut state,
    ))
}

#[test]
fn clean_html_snapshots() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for fixture in fixtures::clean() {
        insta::assert_json_snapshot!(
            format!("clean_{}_html", fixture.name),
            render_html_fixture(&fixture),
        );
    }
}

#[test]
fn broken_html_snapshots() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for fixture in fixtures::broken() {
        insta::assert_json_snapshot!(
            format!("broken_{}_html", fixture.name),
            render_html_fixture(&fixture),
        );
    }
}
