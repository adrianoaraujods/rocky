// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.

//! Host-target test suites for the engine.
//!
//! These run with plain `cargo test` on the host target. Rendering tests need
//! the bundled fonts from `packages/engine/fonts/`. When those files are
//! missing (CI images without a checkout of the repo root) the render
//! assertions skip with a printed note instead of failing.
//!
//! Sources live as `.typ` files under `src/tests/fixtures/`. `fixtures.rs`
//! walks them and documents the contract of each directory.

mod fixtures;
mod harness;

mod characterize;
mod code;
mod equations;
mod fonts;
mod frame_text;
mod headings;
mod highlight;
mod html_items;
mod html_snapshots;
mod ide;
mod incomplete;
mod inputs;
mod map_props;
mod mapper;
mod memory;
mod packages;
mod partition;
mod prefix;
mod properties;
mod recovery;
mod span_index;
mod svgdefs;
mod synth;
mod tooltip;
