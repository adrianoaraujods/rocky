# rocky-engine

Rocky's Typst compiler and IDE engine, compiled to WebAssembly. It is a fork of
[Typbase](https://github.com/lemueldls/typbase)'s `packages/engine` at commit
`ddc758b` (Typst 0.15.1), see ADR-0017. The `@rocky/engine` package
(`packages/engine`) hosts it in a Web Worker.

- Paged (SVG) and inline HTML rendering, split into content-hashed frames.
- Typst syntax, highlighting, hover, autocomplete, and diagnostics.
- Source maps from raw markup to the synthesized document.
- Error recovery, delimiter repair, and the Typst package installer.
  `@rocky/engine`'s `createPackageReader` downloads `@preview` packages from
  Typst Universe for it, and the web build caches them in Cache Storage.

Typbase's spaces, plugins, notebook cells, link extraction and `#typbase.*`
library are removed. Upstream fixes are pulled in by hand.

## Licence

Apache-2.0, like the Typbase code it comes from: see `LICENSE` and `NOTICE`.
Files Rocky changed start with a `Modified by Rocky from Typbase` comment.

## Building

```sh
cargo test -p rocky-engine --lib            # inherited test suite (host)
pnpm --filter @rocky/engine build:wasm      # wasm32 build + wasm-bindgen
```
