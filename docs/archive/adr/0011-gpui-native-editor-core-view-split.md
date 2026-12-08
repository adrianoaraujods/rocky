# UI and editor: GPUI, a native editor split into core and view

> **Archived 2026-12-08 (Tauri + Typst restart).** Status: **Superseded** by [ADR-0013](../../adr/0013-restart-tauri-and-typst-notes.md). GPUI is dropped for Tauri; the native-from-scratch editor is dropped.

ADR-0010 made Rocky a Rust desktop app and left the UI framework and editor route open. Research (the framework-landscape and editor-feasibility reports) found no Rust framework that ships a Live Preview-capable editor. So every native route means building the editor view ourselves, at roughly the size of CodeMirror itself (about 20–30k lines for full Live Preview). Decided by grilling in the "UI framework and editor route choice" ticket: Rocky's UI is **GPUI + gpui-component**. The editor is **re-implemented natively in Rust**, with `codemirror-obsidian-md` as the behaviour spec, not as code. **There is no webview fallback.** Building the editor is expected to be most of the MVP's effort.

## Considered Options

- **Tauri 2 + the existing CodeMirror package in a webview**: the cheapest Live Preview (the reference package *is* the implementation), with mobile support today. Rejected because the UI and editor would be TypeScript, against the driver's Rust-everywhere preference. It is also not kept as a fallback: a fallback would mean rebuilding the whole UI, not swapping the editor.
- **egui**: Rust everywhere, the best tooling for agents to test the UI, and Android support today. Rejected because immediate mode lays text out again every frame, which works against long notes. It would also need the largest from-scratch editor and more hand-built app chrome to look like Obsidian.
- **GPUI** was chosen because its text primitives already carry a production editor (Zed), it has the strongest Linux IME of the three, and gpui-component supplies the virtual list, dock/tabs and theming.

## Consequences

- **Supersedes ADR-0007** (CodeMirror 6 + remark). Its editing model stands: **Live Preview is the MVP's default mode**, Source mode is the toggle, and the buffer is the file. It is built **Source mode first, then Live Preview**, and the MVP isn't done until Live Preview ships.
- **Amends ADR-0010's crate layout** from three crates to four. The Rocky-agnostic editor becomes an **editor core** (no UI dependency: rope, transactions, history, the parser and Obsidian constructs, the decoration set, every editing command; the reference's tests port here) plus a thin **GPUI editor view** crate. Both are MIT/Apache-2.0. A mobile host, or a framework swap, replaces only the view crate.
- **From scratch means the editor, not the chrome.** gpui-component provides the app chrome (file tree, dock, tabs, splits, settings controls, theming). The editor view is our own GPUI element. gpui-component's editor (Apache-2.0) and Zed's display map are studied for ideas but not copied. Zed's editor crates are GPL and must not be copied into the MIT/Apache crates.
- **GPUI churn:** we depend on the GPUI git revision pinned by the gpui-component release we use, and upgrade both together, on purpose, on a branch with the full test suite.
- **Live Preview risk is front-loaded, not gated.** The first build step after the editor core is a design probe: a rough GPUI view for the hardest cases (caret motion across hidden markers under soft wrap, the checkbox widget, clicking into a callout title, an image embed, IME preedit). It shapes the view crate's design before Source mode settles on one. It is not a go/no-go gate.
- **Escape hatch:** if GPUI fails us (an IME bug that can't be fixed, unabsorbable churn, abandonment), we write a new view crate and app shell on another native framework. The editor core and `rocky-core` survive untouched. No alternative is chosen in advance.
- **Mobile** stays after the MVP. GPUI has experimental iOS and no Android today, so mobile reach rests on the core/view split, not on the framework.
