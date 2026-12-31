# Builds and their tests

Setup and commands that only some tasks need. The everyday checks are in `AGENTS.md`.

## WebAssembly

`pnpm build` compiles `rocky-engine` into `packages/engine/wasm/` and `rocky-wasm` (the
vault core for the web) into `packages/client/wasm/` and `rocky-spelling` into
`packages/spelling/wasm/`, all gitignored. Typst's own fonts, for PDF exports, are copied
next to the engine from its `typst-assets` crate. It needs `wasm-bindgen-cli` at the exact `wasm-bindgen` version in `Cargo.lock`:
`cargo install --locked wasm-bindgen-cli --version <version>`.

`cargo test -p rocky-core --target wasm32-unknown-unknown` runs the `rocky-core` suite on
`wasm32` in Node, with the runner that ships with `wasm-bindgen-cli`.

## Playwright

Install the browsers once: `pnpm --filter @rocky/web exec playwright install chromium firefox`.

`pnpm e2e [files]` (`tooling/e2e/run.mjs`) builds and runs both suites. To run Playwright
yourself, for its UI or a trace: `cargo build -p rocky-server`, build the web app, then
`pnpm --filter @rocky/server exec playwright test <files>`. `ROCKY_SERVER_E2E_PORT` gives a
parallel run its own server and vault, and `ROCKY_E2E_PORT` does the port of the web suite.

## Linux desktop

The Tauri shell (`apps/tauri/src-tauri`) is in the Cargo workspace, so `cargo clippy` and
`cargo test --workspace` need WebKitGTK 4.1 too: `libwebkit2gtk-4.1-dev librsvg2-dev
libsoup-3.0-dev` on Ubuntu.

- Build: `pnpm --filter @rocky/tauri bundle` writes the AppImage and deb into
  `target/release/bundle/`.
- Launch test: `node apps/tauri/scripts/launch-test.mjs <AppImage or binary>`, under
  `xvfb-run` when there is no display. It waits for the sample note to render, and checks
  that a system font reaches the engine: `DejaVu Sans`, or
  `ROCKY_LAUNCH_TEST_FONT=<family>`.

## Large vaults

- `node tooling/perf/make-vault.mjs <new folder>` makes a vault of 161,000 files, mostly
  code; its first lines list the other shapes and sizes.
- `ROCKY_BENCH_VAULT=<folder> cargo bench -p rocky-core` times the core on one.
- `cargo run --release -p rocky-core --example read_files -- <folder>` reads each file on
  its own and names those that crash Rocky or take long; its first lines say more.
- `node tooling/perf/measure-desktop.mjs <folder>` opens one in the desktop app and reports
  time, freezes and memory. It needs `dbus-run-session`, `xvfb-run` and a build with the
  inspector:
  `cargo build --release -p rocky --features tauri/custom-protocol,tauri/devtools`, after
  `pnpm --filter @rocky/tauri build`. `--restore` starts with two notes and the backlinks
  open, as the last session left them; `--cold` with nothing in the disk cache.
- `node tooling/perf/measure-changes.mjs <folder>` does the same while other programs change
  the vault: a checkout, an install, a log that grows, and `--idle <minutes>` of nothing.
- `node tooling/perf/measure-use.mjs <folder>` times what a person does in it: opening files
  of each kind, large ones too, quick open, search, and renaming, moving and deleting.

## Android

Needs JDK 17, an Android SDK with `platforms;android-37.0` and `build-tools;37.0.0`, NDK
28.2.13676358, `ANDROID_HOME` and `NDK_HOME` set, and the Rust targets
`x86_64-linux-android aarch64-linux-android`.

- Build, in `apps/tauri`:
  `pnpm tauri android build --debug --apk --target x86_64 --target aarch64` writes
  `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`.
- Launch test: `node apps/tauri/scripts/android-launch-test.mjs <apk>` installs it on the
  device `adb` sees: a phone, or an emulator such as
  `system-images;android-36;google_apis;x86_64`. It waits for the sample note to render,
  checks for the font `Roboto` (or `ROCKY_LAUNCH_TEST_FONT`), and reports the engine's
  compile times on that device.
