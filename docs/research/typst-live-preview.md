# Typst live preview: landscape and the Typbase design

Research behind [ADR-0013](../adr/0013-restart-tauri-and-typst-notes.md), done in December 2026 while deciding between GPUI and Tauri. The goal: an Obsidian-like editor where every block is rendered except the one the cursor is in, with Typst as the document language.

**Caveat:** sections 1–3 come from search summaries; those repos were not opened, so check each one is still active before relying on it. Section 4 (Typbase) comes from reading its source (Apache-2.0, last commit 2026-12-07).

## 1. Projects doing "focus reveals source" with Typst

| Project | What it does | Why it's useful |
|---|---|---|
| [flatflax/typst-editor](https://github.com/flatflax/typst-editor) | Prototype "Live cursor" view: every paragraph rendered except the focused one, which becomes editable source. Real Typst compiler. | Exactly the interaction model. |
| [Typbase](https://github.com/lemueldls/typbase) | CodeMirror-based Typst editor with inline WYSIWYG preview, plus split, source and read modes. Tauri app. | The closest to an "Obsidian for Typst". See section 4. |
| [codemirror-visual-markup](https://codeberg.org/TeXlyre/codemirror-visual-markup) | Experimental CodeMirror 6 package for visual editing of LaTeX and Typst. | A reusable editor extension; unstable API. |
| [ortic/typst-wysiwyg](https://github.com/ortic/typst-wysiwyg/) | Block-based WYSIWYG on ProseMirror (TipTap), Typst compiled in the browser via WASM. | Shows the block-based approach. |

[Moraya](https://moraya.app/en/typst/) notes that for full Typst documents the usual model is still source plus a preview pane; true inline WYSIWYG is mostly at prototype stage.

## 2. Markdown with Typst math (Obsidian plugins)

Not Rocky's route any more (notes are `.typ`), but these use the same CodeMirror 6 decoration mechanism:

- [Typst Mate](https://community.obsidian.md/plugins/typst-mate): replaces MathJax with Typst; its CodeMirror extensions [replace math with rendered SVG](https://deepwiki.com/azyarashi/obsidian-typst-mate/5.5-live-preview-in-editor).
- [obsidian-wypst](https://github.com/0xpapercut/obsidian-wypst), [obsidian-typst](https://github.com/fenjalien/obsidian-typst), [Typst Live](https://community.obsidian.md/plugins/typst-live), [Tinymist for Obsidian](https://community.obsidian.md/plugins/tinymist).

## 3. Engine pieces

- **`typst` + `typst-ide` (Rust):** the compiler, plus `jump_from_cursor` / `jump_from_click` that [map source positions to output and back](https://forum.typst.app/t/implementing-gliimpse-in-a-typst-editor/3582).
- **[tinymist-preview](https://docs.rs/crate/tinymist-preview/latest):** incremental SVG preview that diffs output instead of redrawing; reference for low keystroke latency.
- **[typst.ts](https://github.com/myriad-dreamin/typst.ts):** WASM compiler and renderer for the web.
- **HTML export:** [still experimental](https://www.typst.app/docs/web-app/export-and-preview) (feature flag since Typst 0.14, single file). Not reliable enough to base rendering on.
- Native renderers (only relevant if a non-webview UI comes back): [Velyst](https://docs.rs/velyst) (Vello/Bevy), [GORBIE's typst widget](https://docs.rs/crate/GORBIE/0.9.8/source/src/widgets/typst_widget.rs), [typstrx](https://pub.dev/documentation/typstrx/0.1.0/) (`typst-svg` + `resvg`), [Velotype](https://users.rust-lang.org/t/velotype-a-native-rust-markdown-editor-built-for-wysiwyg-writing/140046).

## 4. How Typbase is built

| Layer | Technology |
|---|---|
| Shell (desktop and Android) | **Tauri 3 (alpha)**, system webview via `wry` |
| UI | **Nuxt / Vue 3** |
| Editor | **CodeMirror 6** + its own `@typbase/codemirror` package |
| Typst engine | **Rust compiled to WASM** (`@typbase/engine`) on `typst`, `typst-ide`, `typst-svg`, `typst-html`, `typst-syntax` 0.15.1 |
| Sync | Loro CRDTs over the AT Protocol |
| Search | sqlite-wasm with vector search, plus transformers.js |

- The engine runs in the webview as WASM, not on Tauri's Rust side. The native side is small: filesystem, system fonts, deep links, updater.
- The editor came from the author's earlier project, [Mnemo](https://github.com/lemueldls/mnemo).
- It vendors a patched `typst-html` that emits per-element CSS for the HTML render mode.

### The live preview mechanism

Files: `packages/engine/src/source/`, `packages/engine/src/renderer/paged/items.rs`, `packages/codemirror/src/frames.ts`.

1. **Three copies of each note** (`source/mod.rs`):
   - **Raw:** what the user typed. All editor positions refer to it.
   - **Synth:** a generated prelude (page width = editor width, theme colours, text defaults) + the raw content, with **each top-level block wrapped in `#block(...)`**.
   - **Render:** a throwaway copy of synth with syntax errors auto-repaired (unclosed `$` and quotes), so a half-typed equation doesn't break the rest.
   - A `SourceMap` translates positions between the three.
2. **Compile the whole document once, then cut it into frames.** The laid-out page is split into one chunk per source block using the `#block` boundaries and source spans. Numbering, `@refs`, `set`/`show` rules and queries stay correct because it is one real compile. (Compiling each block separately with a shared preamble breaks counters and references.)
3. **Block classification** (`SynthBlock` in `source/synth.rs`): structural nodes (`#let`, `#set`, `#show`, `#import`, comments) are never wrapped, since that would change their scope. Inline content and list items are handled specially to keep list spacing. Math blocks are cropped to the equation's box.
4. **Each frame is SVG (or HTML) with a source byte range.** In the editor, `frameIsInactive()` replaces a range the selection doesn't touch with the rendered widget. When the cursor enters, the source shows **with the frame's height reserved** (`frameActiveDecorations`), so nothing jumps.
5. **Caching:** frames are content-hashed; the client tells the engine which hashes it has and unchanged frames come back without SVG. Glyph and gradient definitions are shared in one `<defs>`. LRU caches.
6. **Theming:** `theme.css` reads everything from `--typst-*` CSS custom properties, which also answers "users can add custom CSS".

## 5. Licences

| Code | Licence | Requirement |
|---|---|---|
| CodeMirror 6 (`@codemirror/*`, `lezer`) | MIT | Keep the notice if substantial parts are copied or translated. |
| Typbase (app and packages) | Apache-2.0 | Keep the licence and NOTICE, mark changed files. Includes a patent grant. |
| Zed editor crates | mostly GPL-3.0 (only `gpui` is Apache-2.0) | Study only; copying makes the code GPL. |

Apache-2.0 code can go into an AGPL-3.0, MIT or GPL-3.0 project, but not GPL-2.0-only.

## 6. Why Tauri over GPUI

| Requirement | GPUI | Tauri |
|---|---|---|
| Desktop | Yes | Yes |
| Mobile | No, nothing on its roadmap | Android and iOS (Tauri 2) |
| Web build | No | Same codebase |
| Live-preview editor | Build it yourself (months) | CodeMirror 6 + Typbase's packages today |
| User CSS / theming | Partial imitation | Real CSS |
| Accessibility, IME, spellcheck | Limited or self-built | Mostly free from the platform |

The Rust benefits mostly survive: the hard logic (Typst compile, frame splitting, source map) is Rust either way, and the UI can be Rust too (Dioxus/Leptos) with CodeMirror as a JS island.

### Things to check early on this route

- **Where the engine runs:** WASM in the webview (one path for web and native) vs native Rust (faster on low-end phones, but SVG crosses IPC). Start with WASM and move only if phone profiling says so.
- **Tauri 2 vs 3:** Tauri 2 is stable with iOS + Android; Typbase is on 3 alpha and only ships Android.
- **Mobile editing:** test touch selection and virtual keyboards against rendered frames early.
