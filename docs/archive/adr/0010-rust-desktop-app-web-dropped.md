# Rust desktop app: the web surface is dropped

> **Archived 2026-12-08 (Tauri + Typst restart).** Status: **Superseded** by [ADR-0013](../../adr/0013-restart-tauri-and-typst-notes.md). Rocky is a Tauri app with mobile in scope, not a Rust-UI desktop-only app. A Rust core still holds.

Rocky was charted (map #1, ADR-0006/0009) as a self-hosted Node/TypeScript web app — Express 5 + a React SPA, tRPC + SSE between them. Before any product code shipped (the #12 bootstrap was rolled back to `old`), the driver redrew the product: Rocky is a **desktop app that behaves like Obsidian**, built on the domain decisions already locked (ADR-0001/0002/0003/0005), written in **Rust** for performance and footprint at a ~100k-file vault. All web surfaces are dropped. Decided while charting the Rust re-architecture wayfinder map.

## Considered Options

- **Keep the TS web app**: rejected — the driver wants a local desktop app, not a served one; the web-specific machinery (server, transport, auth-later) no longer earns its place.
- **Electron (TS) desktop**: rejected — Rust is chosen for performance and footprint; Electron's per-app Chromium is the opposite trade.
- **Rust core + TS/web UI vs Rust everywhere**: *not decided here.* The driver prefers Rust everywhere; whether the editor (the product's hardest part, modelled on `codemirror-obsidian-md`) can be Rust-native for the MVP is left to research and the UI-framework/editor-route grilling.

## Consequences

- **Supersedes ADR-0006** (one frontend, many hosts) with *one core, desktop host now, mobile host later*: a Cargo workspace of three crates — `rocky-core` (vault engine, index, watcher, link resolution, Markdown model; no UI), a **Rocky-agnostic editor crate** (behaviour reference: `codemirror-obsidian-md`; MIT/Apache-2.0, published to crates.io from this workspace, extracted to its own repo once its API settles), and the `rocky` desktop app that wires them.
- **Supersedes ADR-0009** (tRPC + SSE): there is no server↔client wire.
- **ADR-0007** (CodeMirror 6 + remark) and the *implementation* half of **ADR-0004** (chokidar, Node JSON) are reopened; the index *model* (derived, rebuildable, watcher-as-accelerator + sweep) stands.
- **Linux-first MVP**; macOS/Windows/mobile are post-MVP, but mobile reach is a framework-selection criterion. Trash-based delete (ADR-0008) stays XDG-only for the MVP.
- **Publishing** (the Fumadocs/remark renderer-sharing story) leaves Rocky: the driver's `obsidian-md` project covers it.
- Code is written 100% by agents, so agent fluency in a framework is a first-class selection criterion.
- The AGPL-3.0 license, the Markdown contract, identity/frontmatter, and the clone model are unchanged. Aligning Rocky's contract with `obsidian-md`'s (e.g. block IDs) so both read one vault is deferred post-MVP.
