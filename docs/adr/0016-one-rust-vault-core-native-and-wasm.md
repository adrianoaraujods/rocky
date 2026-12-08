---
status: accepted
---

# One Rust vault core, native where possible and WASM on the web

The vault core (the vault index, note-name registry, tree overlay, clones, properties, link resolution, backlinks, rename rewriting, trash, ignore patterns, watching) is **one Rust crate, `rocky-core`**. It runs **natively** inside the Tauri process on desktop and Android and inside the self-hosted server, and is compiled to **WASM in a Web Worker** only for the web. Rocky chose Tauri for performance, and this is the only shape where that pays off: native file access, a real file watcher and parallel parsing on all cores, with the UI receiving small index results and change events instead of file bytes.

## Considered Options

- **A. TypeScript core in the webview everywhere.** On Tauri every file read crosses IPC as bytes (a 5,000-note vault is 5,000 round trips or hand-written batching). There is no complete TypeScript Typst parser, so link and property extraction would still call Rust through WASM, as Typbase does (`extract_links` on `typst-syntax`). Single-threaded at best (one Worker). A shared server would have to be Node.
- **B1. Rust core as WASM in the webview everywhere.** Parsing is Rust, but it already was in A. WASM has no filesystem, so all reads still go through JS and over IPC on Tauri. Same bottleneck as A, plus awkward async IO through `wasm-bindgen`. Tauri's native side would sit unused.
- **B2 (chosen).** Native builds use `std::fs`, `notify` and `rayon` + `typst-syntax`; the WASM build swaps in JS-backed storage. The cost: an async storage trait with native and JS-backed implementations, two build targets checked in CI, and a client interface with three transports (Tauri commands, Web Worker, HTTP/WebSocket).

Faster iteration in TypeScript was explicitly not a deciding factor for the driver.

## Consequences

- The UI never touches storage directly; it talks to the core through one TypeScript client interface, and only the app entry points (`apps/web`, `apps/tauri`) pick a transport.
- The core's test suite runs both natively and on `wasm32` to prove the two builds behave the same.
- The self-hosted server reuses the same crate (ADR-0019).
