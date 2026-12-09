// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

//! Source management: the raw/pristine-synth/render-source model.
//!
//! Every note is backed by three Typst source files and up to four
//! coordinate spaces:
//!
//! - **Raw** (`raw_id`): Exactly what the user typed. Nothing is added or
//!   removed. All editor-facing positions (diagnostics, cursor locations, hover
//!   ranges) are expressed in raw byte offsets.
//!
//! - **Synth** (`synth_id`): A synthesized intermediate file produced by
//!   [`synth::sync_source_context`] on every recompile. It contains:
//!   1. A generated prelude (page geometry, color theme, text defaults)
//!   2. The raw source's content, with block-level wrappers added around each
//!      run of content-producing top-level nodes
//!
//!   The synth is never mutated after it is built. IDE features read it and
//!   its [`SourceMap`](map::SourceMap), so error recovery must not poison it.
//!
//! - **Render** (`render_id`): A disposable copy of the synth the renderer
//!   compiles. It is built from the *repaired* raw text (missing `$` and math
//!   string quotes closed, see [`delimiters`]) and is the only file error
//!   recovery rewrites.
//!
//! The [`SourceMap`](map::SourceMap) describes each text as a sequence of
//! copied and generated segments, so compiler output can be translated back to
//! coordinates the editor understands. Every lookup is total and monotone.
//! Callers pick a [`Side`](map::Side) at generated spans.
//!
//! ## Invariant
//!
//! `sync_source_context` rebuilds the pristine synth and render source from
//! scratch on every call. The pristine file does not change until the next
//! sync. The render file changes during a render (delimiter repair, error
//! marks, block blanking) and is rebuilt on the next sync.

mod context;
mod delimiters;
mod frame_text;
mod map;
mod properties;
mod synth;

pub use context::{DEFAULT_LINE_HEIGHT_RATIO, EngineConfig, SourceContext};
pub use delimiters::{DelimiterFix, RawFixups, delimiter_diagnostics, find_fixes};
pub use frame_text::{
    FrameText, FrameTextFrame, FrameTextGlyph, FrameTextRun, layout_hash, source_hash,
};
pub use map::{Segment, SegmentKind, Side, SourceBuilder, SourceMap};
pub use properties::mask_header;
pub use synth::{
    RenderTarget, SynthBlock, SynthLayout, SynthResult, sync_source_context,
    sync_source_context_with_layout, sync_source_context_with_layout_host_blocks,
    sync_source_state, sync_source_state_with_layout,
};
