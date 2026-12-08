---
status: accepted
---

# Tauri 3 alpha with the wry runtime

Rocky's shell is **Tauri 3 (alpha)** using the `wry` runtime (the system webview), with every Tauri crate and npm package pinned to an exact version. We chose an alpha over stable Tauri 2 on purpose. iOS, the main thing Tauri 2 had that 3 lacked, is postponed because the driver has no Mac. Typbase's native code (fonts, storage, Android system bars, updater) is written against Tauri 3, so it ports almost unchanged. And Tauri 3's split runtimes let us switch to the bundled-Chromium CEF runtime later without leaving Tauri.

## Considered Options

- **Tauri 2.13 (stable, Android + iOS):** the safe default. Rejected because iOS is out of scope for now, and staying on 2 means porting Typbase's native code down and migrating up later. The migration from 2 to 3 looks small (removed `tao`/`wry` re-exports and `webview_version`, `run_on_main_thread`, minimum Rust 1.95), so we'd rather start on 3.
- **Tauri 3 with the CEF runtime now:** one Chromium engine on Linux and Android, but a much bigger app and little real-world use. Kept in reserve.

## Facts at decision time (2026-12-08)

Tauri 3 has had seven alphas since 2026-09-13 (alpha.6 on 2026-11-06); its official plugins are at alpha.3. Tauri 2 is still maintained in parallel (2.12 on 2026-09-26, 2.13 on 2026-11-28). There is no announced stable date.

## Consequences

- Breaking changes can arrive between alphas; pinning makes each upgrade a deliberate commit.
- Community Tauri plugins may not support 3 yet; prefer official plugins or small in-repo commands.
- iOS needs this ADR revisited (Tauri 3's iOS story, a Mac or a macOS CI runner).

## Revisit if

Tauri 3 ships stable (move to stable), WebKitGTK paints frames too slowly on Linux (switch to the CEF runtime), or iOS comes back into scope.
