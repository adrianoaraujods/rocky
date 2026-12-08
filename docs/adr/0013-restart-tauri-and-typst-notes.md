# Restart: Tauri app, notes are Typst files

Rocky was charted twice in this repo: as a self-hosted TypeScript web app (map #1, ADR-0001–0009), then as a Rust desktop app on GPUI with a native editor (map #28, ADR-0010–0012). Before any product code shipped, the driver changed two things that redraw most of those decisions:

1. **The app is built on Tauri**, not GPUI. Mobile (Android, iOS) is a real target, and the app should closely resemble [Typbase](https://github.com/lemueldls/typbase), including its browser-based features.
2. **Notes are Typst files (`.typ`).** Markdown as the on-disk format is dropped, and so is KaTeX: Typst replaces both the note format and the math engine.

Everything from earlier eras is kept under [`docs/archive/`](../archive/README.md), each ADR with a status banner. This ADR is the new starting point. New ADRs continue from 0014.

## Decided

- **Shell: Tauri.** One codebase for desktop and mobile, using the system webview. GPUI (ADR-0011) is dropped: it has no mobile support, and a native Live Preview editor would have to be built from scratch.
- **Note format: Typst.** A note is one `.typ` file in the vault. Live preview renders Typst output (Typbase-style), not Markdown.
- **Open source.** The license stays **AGPL-3.0-or-later** (reasoning in [ADR-0023](0023-keep-agpl-3.0-or-later.md)).
- **Reference implementation: Typbase** (Apache-2.0). Its live preview design is the model: compile the whole document once, split the laid-out output into one frame per top-level source block, and show source only for the block under the cursor, keeping the frame's height so the page doesn't jump. See [`docs/research/typst-live-preview.md`](../research/typst-live-preview.md).

## Carried forward from the archive

These still hold. The text that records them is in `docs/archive/adr/`.

- **Local files are the truth** (ADR-0001). The vault is a plain folder tree, and `.rocky/` holds only derived, rebuildable state. If Rocky stops, the files remain a usable Typst tree.
- **Note identity is the filename** (ADR-0003, first half), now minus `.typ`. Duplicate names are possible; uniqueness is a workspace setting.
- **Derived vault index model** (ADR-0004): one rebuildable index, a file watcher as an accelerator, and a periodic full sweep that reconciles it.
- **Clone model** (ADR-0005): one physical home plus extra clone positions shown only in the tree overlay; never symlinks.
- **Trash-based delete** (ADR-0008): the app never destroys files.
- **"Simplify or it won't finish"**: four attempts (v0–v3) stalled on scope before code shipped.
- **Agent-written code**, so how well agents know a library is a selection criterion (ADR-0010).
- **Project logistics** (#10): DCO sign-off, Contributor Covenant, issue forms, decision-first workflow (CONTRIBUTING.md).

## Reopened (to decide next)

Updated 2026-12-08: almost everything below is now settled by ADR-0014 to ADR-0023 and spec #38.

- **Typst syntax for Rocky's concepts.** Typst has no YAML frontmatter and no `[[wikilinks]]`. Decide how a note declares title, aliases, clone parents (`parent:`), tag-ness and attributes (e.g. `#metadata(...)`, `#set document(...)`, or a Rocky import). Also decide how note-to-note links, path links, embeds and heading targets are written, and how they stay readable outside the app. → **Settled** by [ADR-0020](0020-properties-as-yaml-in-a-typst-comment.md) (properties) and [ADR-0021](0021-rocky-scheme-links.md) (links, embeds, headings).
- **Cross-note behaviour in Typst.** Whether a note can `#import` another note, and how the index resolves links when notes are compiled one at a time. → **Settled**: links are resolved statically by the index and embeds use `#include` ([ADR-0021](0021-rocky-scheme-links.md)). Imports are settled by [ADR-0024](0024-notes-compose-with-typst-imports-no-implicit-prelude.md).
- **Use Typbase or build our own.** Depend on `@typbase/engine` / `@typbase/codemirror`, fork Typbase, or write our own on the same design. Consider talking to its author first. → **Settled** by [ADR-0017](0017-fork-typbase-engine-and-editor.md): fork.
- **UI framework inside Tauri.** A JS framework (Typbase uses Nuxt/Vue), or a Rust one (Dioxus/Leptos) with CodeMirror 6 as a JS island. → **Settled** by [ADR-0018](0018-react-and-shadcn-on-base-ui.md): React + shadcn on Base UI.
- **Where the Typst engine runs.** WASM in the webview (Typbase's choice; also works for a web build) or native Rust on Tauri's side (faster on weak phones, but every SVG crosses IPC). → **Settled** by [ADR-0015](0015-typst-engine-as-wasm-in-the-webview.md): WASM everywhere. The vault core runs natively ([ADR-0016](0016-one-rust-vault-core-native-and-wasm.md)).
- **Tauri version.** Tauri 2 is stable with Android and iOS; Typbase uses Tauri 3 alpha and ships Android only, so iOS is unproven for this stack. → **Settled** by [ADR-0014](0014-tauri-3-alpha-with-wry.md): Tauri 3 alpha, iOS postponed.
- **Web build.** Whether Rocky also ships as a web app ("browser features"), which ADR-0010 had dropped. → **Settled**: yes, with three storage backends ([ADR-0019](0019-storage-backends-and-the-self-hosted-server.md)).
- **Platform order.** ADR-0010 said Linux first, mobile later. Decide which platforms the MVP targets. → **Settled** in spec #38: web, desktop (Linux, Windows, macOS) and Android from milestone 0; iOS postponed.
- **License reasoning.** CONTRIBUTING.md justifies AGPL with "the whole app is a server", which is no longer true. Keep AGPL with new reasoning, or switch. (Apache-2.0 Typbase code can go into either an AGPL or a permissive project.) → **Settled** by [ADR-0023](0023-keep-agpl-3.0-or-later.md): keep AGPL with new reasoning.
- **MVP feature cut and milestones.** The web-era cut (ADR-0008) and the desktop re-cut (#35) are both void. → **Settled** in spec #38 (milestones M0–M3).
- **Tooling, CI, packaging** (#36's questions), now for a Tauri project. → **Settled** in spec #38 (pnpm, Turborepo, Oxlint, Biome, CI matrix). Easy to reverse, so no ADR.
- **Glossary terms tied to Markdown**: wikilink, path link, heading id, reserved property, folder note, `cssclasses`. They are kept in CONTEXT.md under review. → **Settled** in CONTEXT.md; folder notes by [ADR-0022](0022-folder-note-inside-its-folder.md).

## Considered Options

- **GPUI + native editor (ADR-0011):** rejected. No mobile, no web, and months of editor work before any product feature. Custom CSS could only be a partial imitation.
- **Markdown notes with Typst only for math:** rejected. The driver wants Typst as the document language, as in Typbase.
- **Keep the Rust-everywhere preference at any cost:** relaxed. The Typst engine and core stay Rust; the editor (CodeMirror 6) and possibly the UI are web code.

## Consequences

- ADR-0002 (Markdown contract), ADR-0010, ADR-0011 and ADR-0012 are superseded. ADR-0003, ADR-0004, ADR-0005 and ADR-0008 are partly carried forward (see their banners).
- The web-era MVP spec (#11), its build tickets (#13–#27), and the Rust/GPUI map (#28) with its open tickets (#35–#37) are closed as not planned.
- The TypeScript bootstrap code from #12 is kept on the `archive/ts-web-bootstrap` branch for reference.
