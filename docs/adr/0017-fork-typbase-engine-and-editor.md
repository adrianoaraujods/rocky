---
status: accepted
---

# Fork Typbase's engine and CodeMirror packages

Rocky's live preview is built on **vendored forks** of Typbase's `@typbase/engine` (Rust/WASM: the raw, synth and render source copies, the source map, splitting a compile into frames, completion, hover) and `@typbase/codemirror` (frames, highlighting, autocomplete, diagnostics). We don't depend on the npm packages. The published API (0.6.1) is built around Typbase's own concepts (for example `typstPlugin(fileId, spaceId, path, text, prelude, …)`, where spaces are atproto workspaces) and is pre-1.0. Rocky needs its own link, property and prelude semantics. Writing our own on the same design would cost months.

## Considered Options

- **Depend on the npm packages:** fastest start, but every change we need waits on upstream, and the Typbase-specific concepts leak into Rocky.
- **Write our own on Typbase's design:** months of editor work before any product feature, which is the trap that stalled earlier attempts.

## Consequences

- Typbase is Apache-2.0: keep its LICENSE and NOTICE, and mark changed files. Apache-2.0 code may be included in Rocky's AGPL-3.0 project (ADR-0023).
- Remove the Typbase-only parts: spaces, Loro, plugins, notebook cells, the `#typbase.*` library.
- Upstream fixes are pulled in by hand. The fork starts from Typbase's commit of 2026-12-07 (Typst 0.15.1).
- Send the author (lemueldls) a short note saying we're forking, in case they'd like the packages to become host-agnostic upstream.

## Revisit if

Upstream becomes host-agnostic enough that Rocky's changes fit as configuration. Then go back to depending on the packages.
