use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    ops::Range,
};

use typst::WorldExt;
use typst_html::HtmlDocument;
use typst_layout::PagedDocument;
use typst_syntax::{FileId, LinkedNode, RootedPath, Source, Span};

use crate::{
    source::{FrameText, RawFixups, Side, SourceMap, SynthBlock, SynthLayout},
    theme::ThemeColors,
    world::TypstWorld,
};

/// The editor's line-height as a multiple of the text size. Frame crops use
/// it to move their top to the editor's line box (the ascender plus the
/// half-leading), so the rendered text sits on the same baseline as the
/// editor's source text. `cmTheme` sets `line-height: 1.4`.
pub const DEFAULT_LINE_HEIGHT_RATIO: f64 = 1.4;

/// Per-space configuration for rendering (fonts, theme, locale).
#[derive(Debug)]
pub struct SpaceContext {
    /// Default font for this space.
    pub font: String,
    /// Math font for this space.
    pub math_font: Option<String>,
    /// Code font for this space.
    pub code_font: Option<String>,
    /// Theme colors for this space.
    pub theme: ThemeColors,
    /// Locale for this space.
    pub locale: String,
    /// Body text size in points. The value for `#set text(size: ...)` in the
    /// generated prelude. One app pt is one screen px, so the default 16pt
    /// matches the editor's 16px source text.
    pub text_size: f64,
    /// Standard ligatures (`liga`, `clig`). On by default, as in Typst.
    pub ligatures: bool,
    /// Pair kerning (`kern`). On by default, as in Typst.
    pub kerning: bool,
    /// The editor's line-height as a multiple of the text size. See
    /// [`DEFAULT_LINE_HEIGHT_RATIO`].
    pub line_height_ratio: f64,
    /// Apply Typbase's heading, link, quote, shape, math, and code-block
    /// rules. Off keeps the theme, fonts, and syntax theme, and leaves the
    /// rest to the page prelude.
    pub document_style: bool,
}

impl SpaceContext {
    #[must_use]
    pub fn new() -> Self {
        Self {
            font: String::from("Iosevka Concrete Text"),
            math_font: Some(String::from("Concrete Math")),
            code_font: Some(String::from("Iosevka Concrete Code")),
            theme: ThemeColors::default(),
            locale: String::from("en"),
            text_size: 16.0,
            ligatures: true,
            kerning: true,
            line_height_ratio: DEFAULT_LINE_HEIGHT_RATIO,
            document_style: true,
        }
    }
}

impl Default for SpaceContext {
    fn default() -> Self {
        Self::new()
    }
}

/// The inputs and pristine outputs of the last successful synth build. A
/// compile that repeats the same raw text and prelude restores the render
/// source and map from here instead of parsing and building again.
#[derive(Debug)]
pub(crate) struct SyncedInput {
    /// Raw text this build was made from. The world's raw source cannot key
    /// the cache: `highlight` rewrites it on every keystroke, before the
    /// editor's compile microtask runs.
    pub(crate) raw: String,
    /// Full prelude: space settings plus the caller's prelude.
    pub(crate) prelude: String,
    /// Block layout the synth was built with. Editor and document output can
    /// share a raw text and prelude but not a synth.
    pub(crate) layout: SynthLayout,
    /// True when content blocks were wrapped in host HTML elements.
    pub(crate) host_blocks: bool,
    /// Top-level blocks, in repaired-source bytes.
    pub(crate) blocks: Vec<SynthBlock>,
    /// Equation ranges, in repaired-source bytes.
    pub(crate) equation_ranges: Vec<Range<usize>>,
    /// Pristine render map, before recovery splices edits into it.
    pub(crate) render_map: SourceMap,
    /// Pristine synth source, re-inserted into the synth and IDE ids on
    /// restore.
    pub(crate) synth_source: Source,
    /// Pristine render source, re-inserted on restore.
    pub(crate) render_source: Source,
}

/// Per-note rendering context.
///
/// Contains four coordinate spaces and the offset maps between them:
///
/// - **raw**: exactly what the user typed, `raw_id`. Every position the editor
///   sees is in raw coordinates.
/// - **repaired**: the raw text with missing `$`/quote closers inserted,
///   tracked by [`RawFixups`]. Only needed for documents the parser would
///   otherwise swallow.
/// - **synth**: the pristine synthesized source, `synth_id`. Built from the
///   raw text on every sync. Never mutated after that. [`Self::index_map`]
///   describes it and diagnostics-only compiles read it.
/// - **render**: the disposable source the renderer compiles, `render_id`.
///   Built from the repaired text. Error recovery marks and blanks ranges of
///   it and updates [`Self::render_map`] instead of touching the pristine
///   pair. IDE queries parse it too, because tracing an expression compiles
///   [`TypstWorld::main`], and the pristine synth of a page with errors does
///   not compile.
///
/// One `SourceContext` exists per open note. It is created by
/// [`TypstState::create_source_id`] and stored
/// in `TypstState::source_context_map`.
#[derive(Debug)]
pub struct SourceContext {
    /// File ID for the pristine synth. Built by `sync_source_context` on each
    /// recompile and never mutated afterwards.
    pub synth_id: FileId,

    /// File ID for the raw source: exactly what the user typed. Never modified
    /// by the renderer. All positions returned to the editor are in
    /// raw coordinates.
    pub raw_id: FileId,

    /// File ID for the render source: a copy of the synth (built from the
    /// repaired text) that error recovery is allowed to rewrite.
    pub render_id: FileId,

    /// File ID for the IDE trace source.
    ///
    /// Error recovery marks expressions that do not compile. `typst_ide`
    /// resolves field access by tracing values, and tracing compiles
    /// `world.main`, so IDE queries need a compilable main. This file is a
    /// byte-length-equal copy of the pristine synth with each marked range
    /// replaced by a valid expression. Queries outside the marked ranges parse
    /// this file and set `main` to it, so tracing works. Queries inside a
    /// marked range parse the pristine synth instead, where the token under
    /// the cursor is still the user's.
    pub ide_id: FileId,

    /// Which space this note belongs to. Used to look up the associated
    /// [`SpaceContext`] for theme and font settings.
    pub space_id: String,

    /// Tracks the byte-offset correspondence between the raw source and the
    /// pristine synth. Rebuilt on each call to `sync_source_context`.
    pub index_map: SourceMap,

    /// Byte-offset correspondence between the repaired source and the render
    /// source. Cloned from [`Self::index_map`] when no repair was needed.
    /// Error recovery splices its edits into this map.
    pub render_map: SourceMap,

    /// Delimiter insertions applied between raw and repaired text. Empty for
    /// the vast majority of notes.
    pub render_fixups: RawFixups,

    /// Raw ranges error recovery marked in the current render. Used to build
    /// the patched IDE trace source. Cleared on every sync.
    pub marked_raw_ranges: Vec<Range<usize>>,

    /// The most recently compiled paged document for this note, if any.
    /// Cached here so hover and jump-to-source queries can avoid recompiling.
    pub paged_document: Option<PagedDocument>,

    /// Visible text and glyph boxes for the frames of the last paged render.
    /// Page search reads this instead of parsing the frame SVG.
    pub frame_text: FrameText,

    /// Build `frame_text` on the next paged render. Page find turns this on
    /// while its bar is open, so normal compiles skip the extra glyph walk.
    pub find_text: bool,

    /// The most recently compiled HTML document for this note, if any.
    pub html_document: Option<HtmlDocument>,

    /// Rendered page width, as a Typst dimension string (e.g. `"420pt"`
    /// or `"auto"`). Updated by [`TypstState::resize`].
    pub width: String,

    /// Maximum render height in points, if the note is in a fixed-height
    /// context (e.g. a locked sticky note). `None` for scrolling notes.
    pub height: Option<f64>,

    /// Inputs and pristine outputs of the last successful sync, used to skip
    /// the synth build when nothing changed.
    pub(crate) last_sync: Option<SyncedInput>,

    /// The syntax tree of the text parsed most recently, paired with that
    /// text.
    ///
    /// Up to four passes want the tree for the same bytes in one keystroke: the
    /// editor's highlight field runs first, then the delimiter repair, then the
    /// synth, then the pristine synth when a repair happened. They all want the
    /// tree for the same string, so the first one parses and the rest read it
    /// here.
    /// The text is kept alongside it because a tree says nothing about which
    /// bytes it came from.
    parsed: Option<(String, typst_syntax::SyntaxNode)>,

    /// Span to byte range, for the frame walk. Kept across walks until the
    /// compile sources change, since a caret move re-walks the same frames.
    span_index: RefCell<SpanIndex>,

    /// Bumped whenever a compile source is rewritten or rebuilt. The span index
    /// compares it before answering a lookup.
    source_revision: Cell<u64>,

    /// The revision the last sync left the sources at. A sync that reuses its
    /// cached build can restore them only while nothing has rewritten them
    /// since.
    synced_revision: Cell<u64>,
}

/// Every span in a source, resolved in one pass.
#[derive(Debug, Default)]
struct SpanIndex {
    /// Ranges of every node, by span.
    ranges: HashMap<Span, Range<usize>>,
    /// Files already walked, so a second span from the same one is not a second
    /// traversal. A file with no source is recorded too, so a missing file is
    /// asked about once rather than every time.
    walked: HashSet<FileId>,
    /// The source revision this index was built against.
    revision: u64,
}

impl SpanIndex {
    /// Records every node in `source` under its own span.
    fn walk(&mut self, source: Option<&Source>) {
        let Some(root) = source.map(|source| LinkedNode::new(source.root())) else {
            return;
        };

        // An explicit stack, because a deeply nested expression is a recursion
        // this does not need to risk.
        let mut stack = vec![root];

        while let Some(node) = stack.pop() {
            self.ranges.insert(node.span(), node.range());
            stack.extend(node.children());
        }
    }
}

impl SourceContext {
    #[must_use]
    pub fn new(synth_id: FileId, space_id: String) -> Self {
        let raw_id = FileId::new(RootedPath::new(
            synth_id.root().clone(),
            synth_id.vpath().with_extension("raw.typ"),
        ));
        let render_id = FileId::new(RootedPath::new(
            synth_id.root().clone(),
            synth_id.vpath().with_extension("render.typ"),
        ));
        let ide_id = FileId::new(RootedPath::new(
            synth_id.root().clone(),
            synth_id.vpath().with_extension("ide.typ"),
        ));

        Self {
            synth_id,
            raw_id,
            render_id,
            ide_id,
            space_id,
            index_map: SourceMap::default(),
            render_map: SourceMap::default(),
            render_fixups: RawFixups::default(),
            marked_raw_ranges: Vec::new(),
            paged_document: None,
            frame_text: FrameText::default(),
            find_text: false,
            html_document: None,
            width: String::from("auto"),
            height: None,
            last_sync: None,
            parsed: None,
            span_index: RefCell::new(SpanIndex::default()),
            source_revision: Cell::new(0),
            synced_revision: Cell::new(0),
        }
    }

    pub fn synth_source<'a>(&self, world: &'a TypstWorld) -> Option<&'a Source> {
        world.files.get(&self.synth_id)?.source()
    }

    /// Marks the compile sources as changed, so the span index rebuilds on the
    /// next lookup.
    pub(crate) fn bump_source_revision(&self) {
        self.source_revision
            .set(self.source_revision.get().wrapping_add(1));
    }

    /// Records that the current source state is what the last sync produced.
    pub(crate) fn mark_synced(&self) {
        self.synced_revision.set(self.source_revision.get());
    }

    /// A cached sync rebuild restores the sources it saved. That is only the
    /// same state the span index saw if no pass rewrote them since.
    pub(crate) fn restore_sources_changed(&self) -> bool {
        self.source_revision.get() != self.synced_revision.get()
    }

    /// Drops the span index if it was built against other compile sources.
    fn refresh_span_index(&self) {
        let revision = self.source_revision.get();
        let mut index = self.span_index.borrow_mut();

        if index.revision != revision {
            index.ranges.clear();
            index.walked.clear();
            index.revision = revision;
        }
    }

    pub fn synth_source_mut<'a>(&self, world: &'a mut TypstWorld) -> Option<&'a mut Source> {
        self.bump_source_revision();
        world.files.get_mut(&self.synth_id)?.source_mut()
    }

    pub fn raw_source<'a>(&self, world: &'a TypstWorld) -> Option<&'a Source> {
        world.files.get(&self.raw_id)?.source()
    }

    pub fn raw_source_mut<'a>(&self, world: &'a mut TypstWorld) -> Option<&'a mut Source> {
        self.bump_source_revision();
        world.files.get_mut(&self.raw_id)?.source_mut()
    }

    pub fn render_source<'a>(&self, world: &'a TypstWorld) -> Option<&'a Source> {
        world.files.get(&self.render_id)?.source()
    }

    pub fn render_source_mut<'a>(&self, world: &'a mut TypstWorld) -> Option<&'a mut Source> {
        self.bump_source_revision();
        world.files.get_mut(&self.render_id)?.source_mut()
    }

    pub fn ide_source<'a>(&self, world: &'a TypstWorld) -> Option<&'a Source> {
        world.files.get(&self.ide_id)?.source()
    }

    /// Rebuilds the patched IDE trace source from the pristine synth.
    ///
    /// Error recovery marks expressions that do not compile. `typst_ide`
    /// resolves field access by tracing values, and tracing compiles
    /// `world.main`, so IDE queries need a compilable main. Marked ranges are
    /// replaced with equal-length valid expressions there, which keeps byte
    /// positions (and therefore every source-map offset) unchanged. IDE
    /// queries inside a marked range parse the pristine file instead, so the
    /// token under the cursor is still the user's.
    pub fn rebuild_ide_source(&self, world: &mut TypstWorld) {
        let Some(pristine) = self
            .synth_source(world)
            .map(|source| source.text().to_string())
        else {
            return;
        };

        let patched = self.patch_marked_ranges(&pristine);

        world.insert_source(self.ide_id, patched);
    }

    fn patch_marked_ranges(&self, pristine: &str) -> String {
        let ranges = self.patched_synth_ranges();

        if ranges.is_empty() {
            return pristine.to_string();
        }

        let mut patched = pristine.to_string();

        // Equal-length replacements, so applying them in any order keeps the
        // remaining offsets valid.
        for range in ranges.into_iter().rev() {
            let start = range.start.min(patched.len());
            let end = range.end.min(patched.len()).max(start);
            let length = end - start;

            if length == 0 {
                continue;
            }

            let replacement = if length == 1 {
                String::from("0")
            } else {
                let mut text = String::with_capacity(length);
                text.push('"');
                text.push_str(&" ".repeat(length - 2));
                text.push('"');
                text
            };

            patched.replace_range(start..end, &replacement);
        }

        patched
    }

    /// Marked raw ranges mapped into pristine-synth coordinates, merged and
    /// sorted. Marked ranges can nest across recovery passes.
    fn patched_synth_ranges(&self) -> Vec<Range<usize>> {
        if self.marked_raw_ranges.is_empty() {
            return Vec::new();
        }

        let mut ranges = self
            .marked_raw_ranges
            .iter()
            .map(|raw| {
                self.index_map.forward(raw.start, Side::After)
                    ..self.index_map.forward(raw.end, Side::Before)
            })
            .collect::<Vec<_>>();

        ranges.sort_by_key(|range| range.start);

        let mut merged: Vec<Range<usize>> = Vec::new();
        for range in ranges {
            if let Some(last) = merged.last_mut()
                && range.start <= last.end
            {
                last.end = last.end.max(range.end);
            } else {
                merged.push(range);
            }
        }

        merged
    }

    /// Whether a span belongs to one of this note's compile sources. Spans
    /// from the render source show up in diagnostics and frame items after
    /// recovery. Spans from the pristine synth show up in IDE queries.
    #[must_use]
    pub fn owns_span(&self, id: FileId) -> bool {
        id == self.synth_id || id == self.render_id
    }

    /// Raw offset to pristine-synth offset.
    ///
    /// Use [`Side::After`] for cursors and span starts, [`Side::Before`] for
    /// span ends. Positions in dropped source regions clamp to the nearest
    /// segment boundary.
    #[must_use]
    pub fn map_raw_to_synth(&self, raw: usize, side: Side) -> usize {
        self.index_map.forward(raw, side)
    }

    /// Pristine-synth offset to raw offset.
    #[must_use]
    pub fn map_synth_to_raw(&self, synth: usize) -> usize {
        self.index_map.backward(synth)
    }

    /// Raw offset to repaired offset.
    #[must_use]
    pub fn map_raw_to_repaired(&self, raw: usize, side: Side) -> usize {
        self.render_fixups.map().forward(raw, side)
    }

    /// Repaired offset to raw offset.
    #[must_use]
    pub fn map_repaired_to_raw(&self, repaired: usize) -> usize {
        self.render_fixups.map().backward(repaired)
    }

    /// The byte range of a span within its own source.
    pub fn span_range(&self, world: &TypstWorld, span: Span) -> Option<Range<usize>> {
        self.refresh_span_index();

        if let Some(range) = self.span_index.borrow().ranges.get(&span) {
            return Some(range.clone());
        }

        {
            let mut index = self.span_index.borrow_mut();
            let id = span.id()?;

            // `walk` records the file either way, so a missing one is asked
            // about once rather than on every lookup.
            if index.walked.insert(id) {
                index.walk(world.files.get(&id).and_then(|file| file.source()));

                if let Some(range) = index.ranges.get(&span) {
                    return Some(range.clone());
                }
            }
        }

        // Not a node: a span over a byte range rather than a numbered node, or
        // one into a file the walk never reached. Both resolve without a search,
        // and neither is common enough to be worth indexing.
        let range = world.range(span);
        if let Some(range) = &range {
            self.span_index
                .borrow_mut()
                .ranges
                .insert(span, range.clone());
        }

        range
    }

    /// Keeps the span index aligned with the compile sources before a frame
    /// walk. When nothing was rewritten since the last walk, every span the
    /// walk asks about is answered from it instead of a fresh traversal.
    pub fn begin_frame_walk(&self) {
        self.refresh_span_index();
    }

    #[cfg(test)]
    pub(crate) fn span_index_entries(&self) -> usize {
        self.span_index.borrow().ranges.len()
    }

    /// The tree for `text`, parsing it only when the cached one is for other
    /// bytes.
    pub fn parse_cached(&mut self, text: &str) -> typst_syntax::SyntaxNode {
        if let Some((cached, root)) = &self.parsed
            && cached == text
        {
            return root.clone();
        }

        let root = typst_syntax::parse(text);
        self.parsed = Some((text.to_string(), root.clone()));
        root
    }

    /// Repaired-source ranges of every equation found by the last sync. The
    /// paged render needs them after the fact, to tell the editor where the
    /// note's math is when only the equation under the cursor got an overlay.
    #[must_use]
    pub fn last_equation_ranges(&self) -> Vec<Range<usize>> {
        self.last_sync
            .as_ref()
            .map(|last| last.equation_ranges.clone())
            .unwrap_or_default()
    }

    /// Repaired offset to render offset. Recovery internals work in these two
    /// spaces directly. Blocks and equation ranges come from the repaired
    /// parse.
    #[must_use]
    pub fn map_repaired_to_render(&self, repaired: usize, side: Side) -> usize {
        self.render_map.forward(repaired, side)
    }

    /// Render offset to repaired offset.
    #[must_use]
    pub fn map_render_to_repaired(&self, render: usize) -> usize {
        self.render_map.backward(render)
    }

    /// Raw offset to render offset, through the repaired text.
    #[must_use]
    pub fn map_raw_to_render(&self, raw: usize, side: Side) -> usize {
        let repaired = self.render_fixups.map().forward(raw, side);
        self.render_map.forward(repaired, side)
    }

    /// Render offset to raw offset, through the repaired text. Use this for
    /// anything the editor consumes: diagnostics, chunk ranges, jumps.
    #[must_use]
    pub fn map_render_to_raw(&self, render: usize) -> usize {
        let repaired = self.render_map.backward(render);
        self.render_fixups.map().backward(repaired)
    }
}
