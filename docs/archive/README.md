# Archive

Everything Rocky decided before the **Tauri + Typst restart** ([ADR-0013](../adr/0013-restart-tauri-and-typst-notes.md), 2026-12-08). Nothing here was deleted; it was moved so `main` starts clean. Each archived ADR has a status banner saying whether it is **carried forward**, **partly carried forward**, **reopened** or **superseded**.

## Eras

| Era | When | Shape | Where |
|---|---|---|---|
| v0 | Mar 2026 | Electron + Capacitor + Next.js monorepo, Obsidian-plugin compatible "Markdown IDE" | [prior-attempts/v0-electron-markdown-ide](prior-attempts/v0-electron-markdown-ide/) (spec only; code stays in local `rocky_v0`) |
| v1 | May 2026 | Electron + React IDE with MDX live preview, LSP, terminal | [prior-attempts/v1-electron-mdx-ide](prior-attempts/v1-electron-mdx-ide/) (PRD, ADRs, issues; code stays in local `rocky_v1`) |
| v2 | Sep 2026 | Web-first "nodes and cells" document system (JSON nodes pointing at files, Bun execution) | [prior-attempts/v2-node-cell-documents](prior-attempts/v2-node-cell-documents/) |
| v3a | Sep 2026 | Self-hosted TS web app over local Markdown (map [#1](https://github.com/adrianoaraujods/rocky/issues/1), spec [#11](https://github.com/adrianoaraujods/rocky/issues/11)) | ADR-0001–0009, `research/editor-landscape.md`, `research/frontend-landscape.md`, `markdown-contract.md`; bootstrap code on branch `archive/ts-web-bootstrap` |
| v3b | Nov 2026 | Rust desktop app on GPUI with a native editor (map [#28](https://github.com/adrianoaraujods/rocky/issues/28)) | ADR-0010–0012, `research/rust-*.md` |

The prior-attempt numbering (v0/v1/v2) matches the local folders. Their ADR numbers are separate from this repo's.

## ADR status at the restart

| ADR | Title | Status |
|---|---|---|
| [0001](adr/0001-local-files-are-the-truth.md) | Local files are the truth | Carried forward (`.typ` instead of `.md`) |
| [0002](adr/0002-markdown-dialect-and-link-contract.md) | Markdown dialect and link contract | Superseded; Typst link/embed syntax reopened |
| [0003](adr/0003-note-identity-frontmatter-properties.md) | Note identity, frontmatter, properties | Identity carried; frontmatter/properties reopened |
| [0004](adr/0004-derived-vault-index-flat-json-watcher-as-accelerator.md) | Derived vault index | Model carried; implementation reopened |
| [0005](adr/0005-clone-model-home-plus-extra-positions.md) | Clone model | Concept carried; `parent:` mechanism reopened |
| [0006](adr/0006-host-agnostic-core-one-frontend-many-hosts.md) | One frontend, many hosts | Superseded (idea returns with Tauri) |
| [0007](adr/0007-editor-stack-codemirror-source-first-with-live-preview.md) | CodeMirror 6 + remark | Superseded; CodeMirror 6 back in consideration |
| [0008](adr/0008-mvp-feature-cut-trash-based-delete.md) | MVP cut, trash-based delete | Trash delete carried; cut superseded |
| [0009](adr/0009-trpc-request-response-sse-index-stream.md) | tRPC + SSE | Superseded |
| [0010](adr/0010-rust-desktop-app-web-dropped.md) | Rust desktop app, web dropped | Superseded |
| [0011](adr/0011-gpui-native-editor-core-view-split.md) | GPUI, native editor | Superseded |
| [0012](adr/0012-core-architecture-and-library-lock.md) | Core architecture and library lock | Superseded; non-Markdown parts worth re-checking |

## Other files

- [CONTEXT-markdown-era.md](CONTEXT-markdown-era.md): the full glossary as it stood before the restart.
- [markdown-contract.md](markdown-contract.md) and [example-note.md](example-note.md): the Markdown on-disk contract. Useful as a checklist of features the Typst format needs an answer for.
- [research/](research/): six landscape reports (web editors, web frontends, Rust UI frameworks, Rust editor feasibility, Rust core crates, Rust tooling and packaging). The Rust tooling/CI report and the core-crates notes on `notify`, `trash` and `ignore` are still relevant to a Tauri app's Rust side.
