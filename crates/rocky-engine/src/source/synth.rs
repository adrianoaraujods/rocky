// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b: a note's
// properties header is blanked to a plain comment before parsing (ADR-0020).

use std::ops::Range;

use typst_syntax::{LinkedNode, Source, SyntaxKind};

use super::{context::SyncedInput, properties::mask_header};
use crate::{
    bindings::TypstFileId,
    source::{
        DelimiterFix, RawFixups, SegmentKind, SourceBuilder, SourceContext, SourceMap, delimiters,
    },
    state::TypstState,
    world::TypstWorld,
};

/// The result of a synth-building pass.
pub struct SynthResult {
    /// The top-level blocks discovered in the (repaired) raw source, in source
    /// order. Each block's `range` is in repaired-source bytes.
    pub blocks: Vec<SynthBlock>,

    /// Repaired-source ranges of every `equation` node, at any depth, used by
    /// the math error recovery pass to scope finer-grained fixes and by the
    /// paged partition to group an equation's frame items into a tooltip.
    pub equation_ranges: Vec<Range<usize>>,

    /// Closing delimiters the raw source was missing, as found by
    /// [`delimiters::find_fixes`].
    pub delimiter_fixes: Vec<DelimiterFix>,
}

/// A top-level node or contiguous run of nodes from the raw source,
/// corresponding to one independently renderable chunk.
#[derive(Debug, Clone)]
pub struct SynthBlock {
    /// Byte range in the **repaired** source. This is the range the rendered
    /// chunk maps back to in the editor.
    pub range: Range<usize>,

    /// True if this block contains inline content (list items, labels,
    /// or nodes that share a line with their neighbours). Inline blocks
    /// are not wrapped in `#block(...)`.
    pub inline: bool,

    /// True for a list, enum, or term item. Typst lays out the `spacing`
    /// between these items outside, so neither item's chunk bounds contain it.
    /// The partition hands the gap to the upper item's chunk, which is what
    /// makes `list(spacing:)` visible in the editor. The space below the last
    /// item stays out of its chunk.
    pub list_item: bool,

    /// True for a block whose content is a math equation. The editor's line
    /// box does not apply to these: the equation's own box is the crop, and
    /// extending it would change math spacing.
    pub math: bool,

    /// True for definitions, rules, imports, comments, and other nodes that
    /// produce no drawable chunk. Wrapping one in `#block` changes its scope
    /// or how far a rule applies, so fallbacks must never frame it.
    pub structural: bool,
}

/// Output target for rendering.
#[derive(Copy, Clone, PartialEq, Eq, Hash)]
pub enum RenderTarget {
    /// Render as SVG.
    Svg,
    /// Render as PDF.
    Pdf,
    /// Render as HTML.
    Html,
}

/// How the synth arranges top-level source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SynthLayout {
    /// Each top-level line becomes a `#block` wrapper. The paged editor uses
    /// the wrapper boundaries to stack one frame per source line. The wrappers
    /// also add Typst's uniform block spacing between lines.
    Blocks,
    /// The source is copied as written, so Typst lays out paragraphs, headings,
    /// and lists with the spacing the source asks for. Document output uses
    /// this; it matches what `typst compile` produces from the project source.
    Source,
}

impl SynthLayout {
    /// Layout for document output. `preserve_lines` keeps the editor's wrapped
    /// blocks; without it the page compiles as ordinary Typst.
    #[must_use]
    pub const fn document(preserve_lines: bool) -> Self {
        if preserve_lines {
            Self::Blocks
        } else {
            Self::Source
        }
    }
}

#[typst_macros::time]
pub fn sync_source_state(
    id: &TypstFileId,
    text: &str,
    prelude: &str,
    render_target: RenderTarget,
    state: &mut TypstState,
) -> SynthResult {
    sync_source_state_with_layout(id, text, prelude, render_target, SynthLayout::Blocks, state)
}

/// [`sync_source_state`] with an explicit block layout. Document output passes
/// [`SynthLayout::Source`]; editor renders keep the wrapped blocks.
#[typst_macros::time]
pub fn sync_source_state_with_layout(
    id: &TypstFileId,
    text: &str,
    prelude: &str,
    render_target: RenderTarget,
    layout: SynthLayout,
    state: &mut TypstState,
) -> SynthResult {
    let prelude = state.prelude(id, render_target) + prelude + "\n";
    let context = state.source_context_map.get_mut(id).unwrap();

    sync_source_context_with_layout_inner(text, prelude, context, &mut state.world, layout, false)
}

/// Builds all source files for a note and updates its maps.
///
/// Three texts are involved:
///
/// - The **raw** text, exactly what the user typed. All editor positions are
///   in raw coordinates.
/// - The **pristine synth** (`context.synth_id`), built from the raw text. It
///   is never mutated after this call. [`SourceMap`] describes it, and
///   diagnostics-only compiles read it.
/// - The **render synth** (`context.render_id`), built from the *repaired*
///   raw text (missing `$` and quotes closed). Error recovery rewrites ranges
///   of it. The pristine file stays untouched.
///
/// When no repair is needed the render synth is byte-identical to the
/// pristine one and the two maps match.
#[typst_macros::time]
pub fn sync_source_context(
    text: &str,
    prelude: String,
    context: &mut SourceContext,
    world: &mut TypstWorld,
) -> SynthResult {
    sync_source_context_with_layout(text, prelude, context, world, SynthLayout::Blocks)
}

/// [`sync_source_context`] with an explicit block layout.
#[typst_macros::time]
pub fn sync_source_context_with_layout(
    text: &str,
    prelude: String,
    context: &mut SourceContext,
    world: &mut TypstWorld,
    layout: SynthLayout,
) -> SynthResult {
    sync_source_context_with_layout_inner(text, prelude, context, world, layout, false)
}

/// [`sync_source_context_with_layout`] for the HTML item renderer. Each
/// content block is wrapped in an explicit HTML element whose span belongs to
/// the note, so package-generated DOM can still resolve to the block that
/// produced it.
#[typst_macros::time]
pub fn sync_source_context_with_layout_host_blocks(
    text: &str,
    prelude: String,
    context: &mut SourceContext,
    world: &mut TypstWorld,
    layout: SynthLayout,
) -> SynthResult {
    sync_source_context_with_layout_inner(text, prelude, context, world, layout, true)
}

fn sync_source_context_with_layout_inner(
    text: &str,
    prelude: String,
    context: &mut SourceContext,
    world: &mut TypstWorld,
    layout: SynthLayout,
    host_blocks: bool,
) -> SynthResult {
    // A compile with the same raw text and prelude rebuilds nothing. Restore
    // the pristine sources and map that recovery may have rewritten, then
    // hand back the cached structure. The prelude includes the pane width,
    // theme, fonts, and text size, so every setting change is a miss.
    //
    // The check reads the cached input text, not the world's raw source: the
    // editor's syntax-highlight field rewrites that source on every keystroke,
    // before the compile microtask runs, so it always looks unchanged.
    if let Some(last) = &context.last_sync
        && last.raw == text
        && last.prelude == prelude
        && last.layout == layout
        && last.host_blocks == host_blocks
    {
        if context.restore_sources_changed() {
            context.bump_source_revision();
        }

        world.insert_source_object(context.synth_id, last.synth_source.clone());
        world.insert_source_object(context.ide_id, last.synth_source.clone());
        world.insert_source_object(context.render_id, last.render_source.clone());
        context.render_map = last.render_map.clone();
        context.marked_raw_ranges.clear();
        context.mark_synced();
        world.main_id = Some(context.synth_id);

        return SynthResult {
            blocks: last.blocks.clone(),
            equation_ranges: last.equation_ranges.clone(),
            delimiter_fixes: context.render_fixups.fixes().to_vec(),
        };
    }

    // The repair pass parses the raw text, so both synths below can read that
    // tree: the pristine one because it is the raw text, the render one because
    // `repaired` equals the raw text whenever nothing needed closing. Only a
    // note that actually needed a repair parses a second time, for the text the
    // repair produced.
    //
    // Everything below reads the text with its properties header blanked to a
    // plain comment (ADR-0020). Offsets do not move, so the raw source keeps
    // the real text.
    let masked = mask_header(text);
    let fixups = RawFixups::new(
        delimiters::find_fixes_in(&context.parse_cached(&masked), &masked),
        masked.len(),
    );
    let repaired = fixups.repaired(&masked);

    let pristine = if fixups.is_empty() {
        None
    } else {
        Some(build_synth_in(
            &context.parse_cached(&masked),
            &masked,
            &prelude,
            layout,
            host_blocks,
        ))
    };

    let render = build_synth_in(
        &context.parse_cached(&repaired),
        &repaired,
        &prelude,
        layout,
        host_blocks,
    );

    context.raw_source_mut(world).unwrap().replace(text);

    let (pristine_synth, index_map) = match pristine {
        Some(pristine) => (pristine.synth, pristine.map),
        None => (render.synth.clone(), render.map.clone()),
    };

    // Clone the prepared `Source` instead of the text: the text is refcounted
    // inside it, so the IDE and synth ids share one allocation.
    let synth_source = Source::new(context.synth_id, pristine_synth);
    world.insert_source_object(context.ide_id, synth_source.clone());
    world.insert_source_object(context.synth_id, synth_source.clone());

    let render_source = Source::new(context.render_id, render.synth);
    world.insert_source_object(context.render_id, render_source.clone());

    context.index_map = index_map;
    context.render_map = render.map.clone();
    context.render_fixups = fixups;
    context.marked_raw_ranges.clear();
    context.frame_text = Default::default();

    context.last_sync = Some(SyncedInput {
        raw: text.to_string(),
        prelude,
        layout,
        host_blocks,
        blocks: render.blocks.clone(),
        equation_ranges: render.equation_ranges.clone(),
        render_map: render.map,
        synth_source,
        render_source,
    });

    context.mark_synced();
    world.main_id = Some(context.synth_id);

    SynthResult {
        blocks: render.blocks,
        equation_ranges: render.equation_ranges,
        delimiter_fixes: context.render_fixups.fixes().to_vec(),
    }
}

/// What one synth-building pass produced.
struct SynthBuild {
    synth: String,
    blocks: Vec<SynthBlock>,
    equation_ranges: Vec<Range<usize>>,
    map: SourceMap,
}

/// Builds a synth from a plain text source.
///
/// Walks the text's top-level syntax nodes and produces an intermediate
/// source string that:
///
/// 1. Begins with the generated prelude (page geometry, color theme, text
///    defaults).
/// 2. Wraps each run of content-producing nodes in `#block(...)`. Purely
///    structural nodes (`let`, `set`, `show`, imports, comments) are passed
///    through unmodified.
/// 3. Records a [`SourceMap`] segment at every copy and insertion, so offsets
///    translate between the two texts exactly.
///
/// Blank lines between blocks are not copied and add no generated spacing.
/// The wrappers give every top-level block the same `above`/`below` spacing,
/// so a compiled gap does not change with the block's contents.
///
/// ## Block wrapping
///
/// The wrapping turns a paragraph like:
///
/// ```typst
/// Hello, *world*.
/// ```
///
/// into:
///
/// ```typst
/// #block(stroke: 0pt, width: 100%)[
/// Hello, *world*.
/// ]
/// ```
///
/// This is what allows the renderer to later isolate each paragraph's layout
/// contribution from a single compiled document, without recompiling once
/// per paragraph.
///
/// List items, enum items, term items, and labels are copied unwrapped rather
/// than block-wrapped, because boxing them changes how they sit relative to
/// their siblings. The three item kinds also receive the compiled spacing down to
/// the next item (see `SynthBlock::list_item`).
///
/// ## Inline items
///
/// A sequence of nodes with no newline between them (e.g. an inline equation in
/// the middle of a sentence) is collected into a single block. The
/// `SynthBlock::inline` flag is set on any block containing a node from the
/// inline category.
#[typst_macros::time]
/// Builds the synth from an already-parsed tree of `text`.
///
/// The block walk runs for both layouts because recovery needs the block
/// ranges. Only [`SynthLayout::Blocks`] writes wrappers into the output;
/// [`SynthLayout::Source`] copies the text as written after the walk.
fn build_synth_in(
    root: &typst_syntax::SyntaxNode,
    text: &str,
    prelude: &str,
    layout: SynthLayout,
    host_blocks: bool,
) -> SynthBuild {
    let mut builder = SourceBuilder::new(text);
    builder.prefix(prelude);

    let linked = LinkedNode::new(root);

    let equation_ranges = deep_equation_ranges(text, &linked);

    let mut blocks = Vec::<SynthBlock>::new();
    let mut in_block = false;

    let mut last_kind: Option<SyntaxKind> = None;
    let mut last_content_kind: Option<SyntaxKind> = None;

    // End of the last top-level node accepted, used to drop parser error
    // artifacts that point back into text already emitted.
    let mut accepted_end = 0;

    for node in linked.children() {
        let range = node.range();

        if range.start < accepted_end {
            continue;
        }

        accepted_end = accepted_end.max(range.end);

        let leaf = node.get().leaf_text();

        if let Some(until_newline) = leaf.chars().position(|ch| ch == '\n') {
            if in_block {
                // This leaf ends the open block at its first newline.
                in_block = false;

                if let Some(last_block) = blocks.last_mut() {
                    last_block.range.end = (last_block.range.end + until_newline).min(range.end);
                    finish_block(
                        &mut builder,
                        last_block,
                        last_content_kind.or(last_kind),
                        layout,
                        host_blocks,
                    );
                }
            } else if !leaf.trim().is_empty() {
                last_kind = Some(node.kind());
                last_content_kind = (!node.kind().is_trivia()).then_some(node.kind());
                in_block = true;

                blocks.push(SynthBlock {
                    range,
                    inline: false,
                    list_item: false,
                    math: false,
                    structural: false,
                });
            }
        } else {
            last_kind = Some(node.kind());

            if in_block {
                if !node.kind().is_trivia() {
                    last_content_kind = Some(node.kind());
                }

                let last_block = blocks.last_mut().unwrap();
                last_block.range.end = last_block.range.end.max(range.end);
            } else {
                last_content_kind = (!node.kind().is_trivia()).then_some(node.kind());
                in_block = true;

                blocks.push(SynthBlock {
                    range,
                    inline: false,
                    list_item: false,
                    math: false,
                    structural: false,
                });
            }
        }
    }

    if let Some(last_block) = blocks.last_mut()
        && in_block
    {
        finish_block(
            &mut builder,
            last_block,
            last_content_kind.or(last_kind),
            layout,
            host_blocks,
        );
    }

    if layout == SynthLayout::Source {
        builder.copy(0..text.len());
    }

    let (synth, map) = builder.finish();

    SynthBuild {
        synth,
        blocks,
        equation_ranges,
        map,
    }
}

/// Byte ranges of every equation in the tree, `$` delimiters included.
///
/// The walk descends through markup, code, and content blocks, so an equation
/// inside a list item, heading, term item, table cell, or `#box[...]` is found.
/// Only top-level children are walked in [`build_synth_in`], which is what the
/// block loop needs, and that misses all of those.
///
/// An equation nested inside another one (only reachable through a code
/// expression) is not recorded separately: the outer range already covers it,
/// and the error-recovery filter treats a diagnostic inside either as a math
/// error.
///
/// A document with no `$` cannot contain an equation, and the byte scan is three
/// orders of magnitude cheaper than the walk it skips.
fn deep_equation_ranges(text: &str, root: &LinkedNode) -> Vec<Range<usize>> {
    if !text.as_bytes().contains(&b'$') {
        return Vec::new();
    }

    let mut ranges = Vec::new();
    let mut stack = vec![root.clone()];

    while let Some(node) = stack.pop() {
        if node.kind() == SyntaxKind::Equation {
            ranges.push(node.range());
            continue;
        }

        stack.extend(node.children());
    }

    ranges.sort_by_key(|range| range.start);
    ranges
}

/// Writes one discovered block in the selected layout.
fn finish_block(
    builder: &mut SourceBuilder,
    block: &mut SynthBlock,
    kind: Option<SyntaxKind>,
    layout: SynthLayout,
    host_blocks: bool,
) {
    block.structural = kind.is_some_and(is_structural_kind);

    if layout == SynthLayout::Blocks {
        wrap_block(builder, block, kind, host_blocks);
    }
}

/// Nodes that define names or change rules. Framing one in a `#block` changes
/// its scope or how far the rule applies.
fn is_structural_kind(kind: SyntaxKind) -> bool {
    matches!(
        kind,
        SyntaxKind::LetBinding
            | SyntaxKind::SetRule
            | SyntaxKind::ShowRule
            | SyntaxKind::ModuleImport
            | SyntaxKind::ModuleInclude
            | SyntaxKind::LineComment
            | SyntaxKind::BlockComment
    )
}

/// Nodes the synth copies without a `#block` wrapper. This includes content
/// such as contextual expressions and line breaks, which are still framable
/// later.
fn is_unwrapped_kind(kind: SyntaxKind) -> bool {
    is_structural_kind(kind)
        || matches!(
            kind,
            SyntaxKind::Contextual | SyntaxKind::Linebreak | SyntaxKind::Semicolon
        )
}

/// Wraps a block of Typst source for rendering, recording the copy and the
/// generated wrapper text in the builder's map.
#[typst_macros::time]
fn wrap_block(
    builder: &mut SourceBuilder,
    last_block: &mut SynthBlock,
    last_kind: Option<SyntaxKind>,
    host_blocks: bool,
) {
    match last_kind {
        Some(kind) if is_unwrapped_kind(kind) => {
            builder.copy(last_block.range.clone());
        }
        Some(SyntaxKind::ListItem | SyntaxKind::EnumItem | SyntaxKind::TermItem) => {
            builder.copy(last_block.range.clone());
            last_block.inline = true;
            last_block.list_item = true;
        }
        Some(SyntaxKind::Label) => {
            builder.copy(last_block.range.clone());
            last_block.inline = true;
        }
        _ => {
            let wrapper = if host_blocks {
                "#html.elem(\"div\", attrs: (style: \"display: contents\", data-tb-host: \"block\"))[#block(stroke:0pt,width:100%)["
            } else {
                "#block(stroke:0pt,width:100%)["
            };
            builder.generated(last_block.range.start, wrapper, SegmentKind::Wrapper);
            builder.copy(last_block.range.clone());
            let close = if host_blocks { "\n]\n]" } else { "\n]" };
            builder.generated(last_block.range.end, close, SegmentKind::Wrapper);
            last_block.inline = true;
            last_block.math = matches!(last_kind, Some(SyntaxKind::Equation | SyntaxKind::Math));
        }
    }

    builder.generated(last_block.range.end, "\n", SegmentKind::Separator);
}
