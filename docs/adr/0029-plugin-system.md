---
status: accepted
---

# Plugins: one manifest, four tiers, allowed per vault

Every document type and tool other than Typst notes comes from a **plugin**, and the built-in ones register through the same contract a third-party plugin uses (ADR-0027). A plugin is a folder with a `rocky-plugin.json` manifest, modelled on Orca's `orca-plugin.json` v2 schema (MIT). The manifest names the plugin, its version, the Rocky plugin API version it targets, the platforms it runs on, its **tier**, the permissions it needs and what it contributes: document types, tools (each with a default edge, ADR-0028), commands, keybindings and settings. A document type with a `create` field (the text a new file holds, and optionally a built-in icon) is offered by the file tree's New file button next to the vault's note types; the user names the file in the tree and Rocky writes it, so the plugin needs no permission for it. Rocky validates the manifest before loading anything. A plugin whose API version or platform doesn't match is listed but can't be turned on.

## Tiers

Each tier trusts the plugin more than the last:

- **`data`:** files only, such as templates and snippets. No code.
- **`declarative`:** contributions written in the manifest that reuse built-in pieces: mapping an extension to an existing view, commands that call built-in commands, keybindings and settings. No code.
- **`sandboxed-ui`:** HTML and JavaScript in a frame on its own origin, with no access to the app's page or to Tauri. It talks to Rocky only through a message API, and every call is checked against the permissions in its manifest. A page with a vault file open keeps running when that file is renamed or moved: the app sends its reads and saves to the new path. When something else changes the file, the app replaces the page with a new one that reads it again.
- **`trusted-worker`:** code that runs outside the webview. It is defined here so manifests can name it, but it is not built until a plugin needs it. Rocky's own native features (terminals, the vault core) are compiled into the app and don't need it.

## Permissions

A small, coarse set, each mapped to a Tauri capability on desktop and enforced by the message API everywhere: `vault:read`, `vault:write`, `network:<hosts>`, `clipboard`, `open-external`. There are no per-path scopes. The plugins tab shows a plugin's tier and permissions before it is turned on.

## Allowing plugins (as Obsidian does)

- Plugins that ship with Rocky are turned on and off freely in the plugins tab of the settings dialog.
- Third-party plugins live in the vault, in `.rocky/plugins/<id>/`, so they travel with it and work on every platform their manifest allows. Rocky doesn't load them until the vault allows third-party plugins, a switch that starts off (Obsidian's restricted mode). After that, each plugin still starts off and is turned on one by one.
- Both the switch and the list of enabled plugins are workspace settings. A vault synced to another device arrives with the same plugins allowed and on, as an Obsidian vault does.
- Plugins are installed by copying their folder into the vault. There is no registry yet.

## Isolation

Built-in plugins run in the app's page, as React, so they share focus, keybindings, theming, snippets and drag and drop with the rest of the app. Heavy work in them runs in Web Workers (pdf.js already does), which is what keeps the window responsive.

Large libraries that Rocky doesn't control run as `sandboxed-ui` even when they ship with Rocky: the drawing (Excalidraw) and spreadsheet plugins. This exercises the frame host on real plugins and keeps their bugs away from the app's page and Tauri.

A frame protects the app from what a plugin can **reach**, not from a plugin that **hangs**. WebKitGTK and WKWebView run frames on the app's main thread, so a frame stuck in a loop still freezes the window there. Only Chromium (WebView2) puts other-origin frames in their own process.

## Considered Options

- **Every built-in in a frame, like third-party plugins:** looks like it isolates crashes, but on WebKit a frame shares the main thread, so it doesn't. It would cost a message bridge for focus, keys, theming and links, and a copy of CodeMirror in each frame.
- **Plugins in an app-wide folder instead of the vault:** keeps code off synced vaults, but plugins would not follow the vault to the web or the server.
- **Building `trusted-worker` now** (a sidecar program or a WASM runtime): there is no plugin that needs it yet, and a sidecar is desktop only.
- **Asking for consent again on each device:** safer on synced vaults, but the user chose Obsidian's per-vault model.

## Consequences

- Image, code, PDF and Markdown notes are built-in plugins in the app's page. Drawings and spreadsheets are `sandboxed-ui` plugins.
- Rocky's own tools (file tree, search, backlinks, contents), commands, keybindings and workspace settings are contributions of a built-in `core` plugin that is always on and has no switch, so there is no hard-coded tool or command list. A tool in a manifest names a built-in `view` to show (declarative tier); a command names the built-in command it `runs`.
- The plugins tab replaces any per-feature toggles. A profile (CONTEXT.md) writes the enabled list once.
- A malicious synced vault can turn on its own third-party plugins. A frame limits what they can reach, but on WebKit it can still freeze the window.
- A registry and per-device consent can come later without changing the manifest.
