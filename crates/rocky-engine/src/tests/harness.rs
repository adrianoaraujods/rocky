// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

//! Shared setup for the in-crate suites: fonts, page ids, compile helpers.

use std::path::{Path, PathBuf};

use crate::{
    bindings::TypstFileId,
    renderer::paged::{
        PagedRender,
        items::chunk_by_items,
        svg::{SvgRender, render_svgs_by_items},
    },
    source::RenderTarget,
    state::TypstState,
};

/// Font files the render tests install. Names must match what the prelude
/// asks for: `Iosevka Concrete Text` for text, `Iosevka Concrete Code` for code,
/// `Concrete Math` for math.
const FONTS: &[&str] = &[
    "text/IosevkaConcreteText-Regular.ttf",
    "text/IosevkaConcreteText-Bold.ttf",
    "text/IosevkaConcreteText-Italic.ttf",
    "code/IosevkaConcreteCode-Regular.ttf",
    "math/ConcreteMath-Regular.otf",
];

#[must_use]
pub fn fonts_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/engine/fonts")
}

/// True when every font file exists on disk. Render tests bail early without
/// this, but they still assert synth/mapper structure.
#[must_use]
pub fn fonts_available() -> bool {
    FONTS.iter().all(|rel| fonts_dir().join(rel).is_file())
}

/// A fresh state with the bundled fonts installed.
#[must_use]
pub fn state() -> TypstState {
    let mut state = TypstState::new();

    for rel in FONTS {
        match std::fs::read(fonts_dir().join(rel)) {
            Ok(bytes) => state.install_font(bytes),
            Err(error) => eprintln!("test font {rel} not loaded: {error}"),
        }
    }

    state
}

/// Creates a page source in the `test` space and returns its id.
pub fn page(state: &mut TypstState, name: &str) -> TypstFileId {
    state.create_source_id(&format!("pages/{name}.typ"))
}

/// Compiles a page the way the editor does: SVG target through the chunked
/// recovery path. The editor inserts the page text under the synth id before
/// the first compile. The renderer replaces it with the built synth on sync.
///
/// This is the partition on its own, so it leaves no paged document behind. An
/// IDE test that needs one to trace against has to go through
/// [`compile_svg`], which is the path the `compilePaged` binding takes.
pub fn compile(state: &mut TypstState, id: &TypstFileId, text: &str) -> PagedRender {
    state.insert_source(id, text.to_string());

    chunk_by_items(id, text, "", None, RenderTarget::Svg, state)
}

/// Compiles a page through the same path as the `compilePaged` binding, which is
/// the only one that stores the resulting document on the note.
pub fn compile_svg(state: &mut TypstState, id: &TypstFileId, text: &str) -> SvgRender {
    state.insert_source(id, text.to_string());

    render_svgs_by_items(id, text, "", None, state)
}

/// The render source text (the synth the renderer compiles). Tests read it
/// after a sync instead of receiving a copy from the result.
#[must_use]
pub fn render_text(state: &TypstState, id: &TypstFileId) -> String {
    state
        .source_context_map
        .get(id)
        .unwrap()
        .render_source(&state.world)
        .unwrap()
        .text()
        .to_string()
}
