---
status: accepted
---

# The Typst engine runs as WASM in the webview on every platform

Compiling notes into frames (the forked Typbase engine on Typst 0.15) happens in **WebAssembly inside the webview** on every platform: the browser, desktop and Android. The engine is not run natively on Tauri's Rust side. The web build needs the WASM engine anyway, so one code path serves every platform, and rendered SVG never has to cross IPC. This surprises people because the vault core *does* run natively (ADR-0016). The engine is the one piece whose output is rendered right where it's produced.

## Considered Options

- **Native engine on the Tauri side, WASM only for the web:** faster compiles on weak phones, but two engine paths to maintain, and every frame's SVG would cross IPC on each keystroke.

## Consequences

- The engine runs in a Web Worker and asks the host for other files (`#include`, `#image`, packages) through a file-request callback, which the app answers via the core client interface.
- Fonts: system fonts are passed in from the desktop shell; the web build bundles fonts.
- A PDF is made by the same module, in a worker of its own that ends with the export, so notes on screen go on compiling. PDF support is 0.8 MB of the 10.5 MB module (compressed), too little for a second one of nearly the same size. Typst's own fonts are read only then: a PDF is what plain Typst makes of the file, not the preview.

## Revisit if

Profiling on a mid-range Android phone shows WASM compile times make editing feel slow. Then add a native engine for Tauri behind the same engine API.
