//! Source-map invariants: every byte of every fixture must round-trip
//! through copied segments, generated spans must clamp to their insertion
//! point, and both directions must stay in bounds and monotone.
//!
//! The checks are independent of the lookup implementation: they walk the
//! segment list, compare copied bytes against the real texts, and probe every
//! offset rather than sampling.

use crate::{
    source::{RenderTarget, Segment, Side, SourceMap, sync_source_state},
    tests::{fixtures, harness},
};

/// Verifies a map against the two texts it relates.
fn check_map(map: &SourceMap, from: &str, to: &str, name: &str) {
    assert_eq!(map.from_len(), from.len(), "{name}: from_len");
    assert_eq!(map.to_len(), to.len(), "{name}: to_len");

    let problems = map.validate();
    assert!(problems.is_empty(), "{name}: {problems:#?}");

    for (index, segment) in map.segments().iter().enumerate() {
        match segment {
            Segment::Copy {
                from: range,
                to: range_to,
                ..
            } => {
                assert_eq!(
                    &from[range.clone()],
                    &to[range_to.clone()],
                    "{name}: segment {index} copied bytes differ",
                );

                for (source, target) in (range.start..range.end).zip(range_to.start..range_to.end) {
                    assert_eq!(
                        map.forward(source, Side::After),
                        target,
                        "{name}: forward({source})",
                    );
                    assert!(
                        map.forward(source, Side::Before) <= target,
                        "{name}: before({source}) passed the copy start",
                    );
                    assert_eq!(map.backward(target), source, "{name}: backward({target})");
                }
            }
            Segment::Generated {
                from: point,
                to: range,
                ..
            } => {
                for target in range.clone() {
                    assert_eq!(
                        map.backward(target),
                        *point,
                        "{name}: generated backward({target})",
                    );
                }
                assert_eq!(
                    map.forward(*point, Side::After),
                    range.end,
                    "{name}: generated forward({point})",
                );
            }
        }
    }

    let mut last_before = 0;
    let mut last_after = 0;
    for source in 0..=from.len() {
        let before = map.forward(source, Side::Before);
        let after = map.forward(source, Side::After);

        assert!(before <= after, "{name}: sides crossed at {source}");
        assert!(after <= to.len(), "{name}: forward({source}) escaped");
        assert!(
            before >= last_before && after >= last_after,
            "{name}: forward regressed at {source}",
        );

        last_before = before;
        last_after = after;
    }

    let mut last = 0;
    for target in 0..=to.len() {
        let source = map.backward(target);

        assert!(source <= from.len(), "{name}: backward({target}) escaped");
        assert!(source >= last, "{name}: backward regressed at {target}");

        last = source;
    }
}

fn all_fixtures() -> impl Iterator<Item = fixtures::Fixture> {
    fixtures::clean()
        .into_iter()
        .chain(fixtures::broken())
        .chain(fixtures::adversarial())
}

/// Sync alone builds all three maps: raw to pristine synth, raw to repaired,
/// and repaired to render. Each must satisfy the full contract.
#[test]
fn maps_are_sound_for_all_fixtures() {
    for fixture in all_fixtures() {
        let mut state = crate::state::TypstState::new();
        let id = harness::page(&mut state, &fixture.name);

        let _ = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);

        let context = state.source_context_map.get(&id).unwrap();
        let repaired = context.render_fixups.repaired(&fixture.source);
        let synth = context
            .synth_source(&state.world)
            .unwrap()
            .text()
            .to_string();
        let render = context
            .render_source(&state.world)
            .unwrap()
            .text()
            .to_string();

        check_map(&context.index_map, &fixture.source, &synth, &fixture.name);
        check_map(
            context.render_fixups.map(),
            &fixture.source,
            &repaired,
            &fixture.name,
        );
        check_map(&context.render_map, &repaired, &render, &fixture.name);
    }
}

/// Recovery rewrites the render source and splices the render map. The map
/// must still describe the rewritten text exactly.
#[test]
fn recovered_render_maps_stay_sound() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for fixture in all_fixtures() {
        let mut state = harness::state();
        let id = harness::page(&mut state, &fixture.name);

        let _ = harness::compile(&mut state, &id, &fixture.source);

        let context = state.source_context_map.get(&id).unwrap();
        let repaired = context.render_fixups.repaired(&fixture.source);
        let synth = context
            .synth_source(&state.world)
            .unwrap()
            .text()
            .to_string();
        let render = context
            .render_source(&state.world)
            .unwrap()
            .text()
            .to_string();

        check_map(&context.index_map, &fixture.source, &synth, &fixture.name);
        check_map(&context.render_map, &repaired, &render, &fixture.name);
    }
}

/// The debug lab's self-check must pass for every fixture. This exercises
/// bounds and monotonicity over the whole raw/synth/render range.
#[test]
fn check_index_report_is_clean_for_all_fixtures() {
    for fixture in all_fixtures() {
        let mut state = crate::state::TypstState::new();
        let id = harness::page(&mut state, &fixture.name);

        let report = state.check_index_report(&id, &fixture.source, "");
        assert!(
            report.ok,
            "{}: mismatches {:#?}",
            fixture.name, report.mismatches,
        );
    }
}

/// A document that starts with blank lines has no source bytes before its
/// first segment. Mapping offset 0 must clamp, not underflow.
#[test]
fn leading_blank_lines_clamp_instead_of_underflowing() {
    let fixture = fixtures::get("adversarial", "leading_blank");

    let mut state = crate::state::TypstState::new();
    let id = harness::page(&mut state, &fixture.name);
    let _ = sync_source_state(&id, &fixture.source, "", RenderTarget::Svg, &mut state);

    let context = state.source_context_map.get(&id).unwrap();
    let prefix = context.index_map.prefix_len();

    assert_eq!(context.map_raw_to_synth(0, Side::Before), prefix);
    assert!(context.map_raw_to_synth(0, Side::After) >= prefix);
    assert_eq!(context.map_synth_to_raw(0), 0);
    assert_eq!(context.map_synth_to_raw(prefix.saturating_sub(1)), 0);
    // The boundary itself is the first generated wrapper, which sits after
    // the dropped blank lines.
    assert_eq!(context.map_synth_to_raw(prefix), 2);
}

/// Cursor queries at offset 0 of a document with leading blank lines used to
/// panic in the mapper. Both IDE entry points must survive.
#[test]
fn cursor_queries_at_offset_zero_do_not_panic() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let fixture = fixtures::get("adversarial", "leading_blank");

    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);
    let _ = harness::compile(&mut state, &id, &fixture.source);

    let _ = state.autocomplete_at(&id, 0, true);
    let _ = state.hover(&id, 0, 1);
}

/// Two unknown variables in one equation are marked in one recovery pass.
/// Each mark's raw range must cover exactly its own identifier.
#[test]
fn two_errors_in_one_equation_keep_their_raw_ranges() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    let fixture = fixtures::get("adversarial", "two_errors_one_equation");

    let mut state = harness::state();
    let id = harness::page(&mut state, &fixture.name);
    let render = harness::compile(&mut state, &id, &fixture.source);

    assert!(render.document.is_some(), "{:#?}", render.diagnostics);

    let context = state.source_context_map.get(&id).unwrap();
    let mut ranges = context.marked_raw_ranges.clone();
    ranges.sort_by_key(|range| range.start);

    assert_eq!(ranges.len(), 2, "expected two marked ranges: {ranges:?}");
    assert_eq!(&fixture.source[ranges[0].clone()], "notdefined");
    assert_eq!(&fixture.source[ranges[1].clone()], "alsoundefined");
}

/// Closing an unfinished construct shifts everything after it, so a mark has to
/// go back through the repair to reach raw offsets. Left in repaired offsets it
/// covers the wrong text, and next to a multi-byte character it splits one,
/// which panicked while patching the IDE source.
#[test]
fn marks_after_a_repair_are_in_raw_offsets() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for (name, opening) in [
        ("content", "#text(red)[olá\n\n"),
        ("string", "#text(\"olá\n\n"),
        ("fence", "```typ\nolá\n\n"),
        ("nested", "#text([olá\n\n"),
    ] {
        let text = format!("{opening}Equação: $notdefined$é ã 😀\n");

        let mut state = harness::state();
        let id = harness::page(&mut state, name);
        let render = harness::compile(&mut state, &id, &text);

        assert!(render.document.is_some(), "{name}");
        let context = state.source_context_map.get(&id).unwrap();
        assert!(
            !context.render_fixups.is_empty(),
            "{name}: nothing repaired"
        );
        let marked = context
            .marked_raw_ranges
            .iter()
            .map(|range| text.get(range.clone()))
            .collect::<Vec<_>>();
        assert_eq!(marked, [Some("notdefined")], "{name}");
    }
}

/// A leaf's first newline ends the open block. Its offset is in bytes: counted
/// in characters, it split the `é` of an unclosed raw text or comment.
#[test]
fn a_block_ends_at_a_newline_after_multi_byte_text() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for text in ["texto `é\n", "texto `código é ação\nmais\n", "a /*😀\n"] {
        let mut state = harness::state();
        let id = harness::page(&mut state, "multi_byte_leaf");
        let render = harness::compile(&mut state, &id, text);

        assert!(render.document.is_some(), "{text:?}");
    }
}

/// Recovery of the marked source can edit it again, so the marks' placeholders
/// must follow. At their old offsets they split characters or fell outside the
/// source.
#[test]
fn placeholders_follow_marks_moved_by_nested_recovery() {
    if !harness::fonts_available() {
        eprintln!("skipping: bundled fonts missing");
        return;
    }

    for text in [
        "$# *#/*😀a(240))[a\n\n#b]\n#grid(col*umns: (1f",
        "$#t$$ha$ção 😀\" v#block[ec(1,@a2)$\n#ali,gn(",
        "$m_^\"\n\n😀$vec(*1,2) $\n#import \"@preview#text(/",
    ] {
        let mut state = harness::state();
        let id = harness::page(&mut state, "nested_marks");
        let _ = harness::compile(&mut state, &id, text);

        let context = state.source_context_map.get(&id).unwrap();
        assert_eq!(context.render_map.validate(), Vec::<String>::new());
        assert_eq!(
            context.render_map.to_len(),
            harness::render_text(&state, &id).len(),
        );
    }
}
