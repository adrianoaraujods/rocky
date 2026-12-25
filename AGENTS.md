# AGENTS.md

## Agent skills

### Issue tracker

Issues and specs for this repo live as GitHub issues, created via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: one `CONTEXT.md` plus `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Checks

Run these before opening a PR; CI (`.github/workflows/ci.yml`) runs the same on every PR.

- `pnpm install`, then `pnpm build` builds the workspace. It builds `rocky-engine` for `wasm32` into `packages/engine/wasm/` and `rocky-wasm` (the vault core for the web) into `packages/client/wasm/` (both gitignored), which `typecheck`, `test` and `test:e2e` also need. That takes the `wasm32-unknown-unknown` target (in `rust-toolchain.toml`) and `wasm-bindgen-cli` at the exact `wasm-bindgen` version in `Cargo.lock` (`cargo install --locked wasm-bindgen-cli --version 0.2.130`).
- `pnpm lint`: Oxlint with `@shadcn/lint`, the only TS linter. Fix every error. It also enforces that `packages/app` and `packages/ui` never import Tauri or touch browser storage.
- `pnpm format` / `pnpm format:check`: Biome, formatter only (its linter is off).
- `pnpm typecheck` and `pnpm test` (Vitest).
- `pnpm test:e2e`: Playwright in Chromium and Firefox (`pnpm --filter @rocky/web exec playwright install chromium firefox` once). Two suites: `@rocky/web` against the web build, and `@rocky/server` against `rocky-server`, which runs most of the web specs again after signing in. A changed web spec or helper has to pass in both. To run some files of the second: `cargo build -p rocky-server`, build the web app, then `pnpm --filter @rocky/server exec playwright test <files>`; `ROCKY_SERVER_E2E_PORT` gives a parallel run its own server and vault.
- `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`. The workspace includes the Tauri shell (`apps/tauri/src-tauri`), which needs WebKitGTK 4.1 (`libwebkit2gtk-4.1-dev librsvg2-dev libsoup-3.0-dev` on Ubuntu).
- Linux desktop build: `pnpm --filter @rocky/tauri bundle` builds the AppImage and deb into `target/release/bundle/`. The launch test starts one and waits for the sample note to render: `node apps/tauri/scripts/launch-test.mjs <AppImage or binary>` (under `xvfb-run` when there is no display). It also checks that a system font reaches the engine: `DejaVu Sans` by default, or `ROCKY_LAUNCH_TEST_FONT=<family>`.
- Android debug APK: `pnpm tauri android build --debug --apk --target x86_64 --target aarch64` in `apps/tauri` writes `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`. It needs JDK 17, an Android SDK with `platforms;android-37.0` and `build-tools;37.0.0`, NDK 28.2.13676358, `ANDROID_HOME` and `NDK_HOME` set, and the Rust targets `x86_64-linux-android aarch64-linux-android`. The launch test installs it on the device `adb` sees (an emulator such as `system-images;android-36;google_apis;x86_64`, or a phone), waits for the sample note to render and prints a report with the engine's compile times on that device: `node apps/tauri/scripts/android-launch-test.mjs <apk>`. It checks for the system font `Roboto` unless `ROCKY_LAUNCH_TEST_FONT` names another.
- `cargo test -p rocky-core --target wasm32-unknown-unknown`: the `rocky-core` suite again on `wasm32`, under `wasm-bindgen-test` in Node (`.cargo/config.toml` sets `wasm-bindgen-test-runner`, which ships with `wasm-bindgen-cli`).

`pnpm install` turns on `.githooks/commit-msg`, which refuses commits by the sandbox's `agent` user, `Co-Authored-By` lines, and summaries that are not `type(scope): summary` (types in `CONTRIBUTING.md`). CI runs it on a PR's commits. Never add `Signed-off-by` yourself: it is a person's legal statement.

Versions are pinned exactly (npm packages, `rust-toolchain.toml`, `.node-version`); upgrades are deliberate commits.
