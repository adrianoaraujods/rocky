---
status: accepted
---

# Plugins: one manifest, four tiers, allowed per vault

Every document type and tool other than Typst notes comes from a **plugin**, and the built-in ones register through the same contract a third-party plugin uses (ADR-0027). A plugin is a folder with a `rocky-plugin.json` manifest, modelled on Orca's `orca-plugin.json` v2 schema (MIT). The manifest names the plugin, its version, the Rocky plugin API version it targets, the platforms it runs on, its **tier**, the permissions it needs and what it contributes: document types, tools (each with a default edge, ADR-0028), commands, keybindings and settings. A document type with a `create` field (the text a new file holds, and optionally a built-in icon) is offered by the file tree's New file button next to the vault's note types; the user names the file in the tree and Rocky writes it, so the plugin needs no permission for it. The text goes in a file with the type's first extension; one that the user names with another of them starts empty. A new spreadsheet is a whole `.xlsx` workbook this way: a zip archive that happens to be text, so the file is never on disk half made, even when the plugin's page does not start (`packages/spreadsheet-frame/src/new-workbook.ts`). Rocky validates the manifest before loading anything. A plugin whose API version or platform doesn't match is listed but can't be turned on.

## Tiers

Each tier trusts the plugin more than the last:

- **`data`:** files only, such as templates and snippets. No code.
- **`declarative`:** contributions written in the manifest that reuse built-in pieces: mapping an extension to an existing view, commands that call built-in commands, keybindings and settings. No code.
- **`sandboxed-ui`:** HTML and JavaScript in a frame on its own origin, with no access to the app's page or to Tauri. It talks to Rocky only through a message API, and every call is checked against the permissions in its manifest. A page with a vault file open keeps running when that file is renamed or moved: the app sends its reads and saves to the new path. When something else changes the file, the app replaces the page with a new one that reads it again. The text a page writes in any other file, as a tool does, is merged with what changed there since the page last read or wrote it, so that it undoes no edit saved meanwhile; a file it never read is replaced. A page that announces that it saves on request is asked to before it goes (its tab is closed, moved or covered, or the vault is closed), and its tab stays until it has. After 3 seconds the app says that it is still saving, and offers to discard its edits, so that a page that hangs can always be closed; discarding opens the page again, from the file. A page also says when it holds unsaved edits, which keep a temporary tab unless it says that they may not be the user's, and why a save failed; the app shows the reason above it, with the choice to try again or discard. Renaming, moving or deleting a file waits only for the pages that show it, and for those of tools, which may write to any file. Turning the plugin off closes its tabs, its tools' too, once their pages have saved, but for those that cannot; a plugin turned on again meanwhile keeps them. A save of the file the page was opened for is refused when another program changed that file since the page read or saved it. The page keeps its edits, and Rocky asks the user which version to keep.
- **`trusted-worker`:** code that runs outside the webview. It is defined here so manifests can name it, but it is not built until a plugin needs it. Rocky's own native features (terminals, the vault core) are compiled into the app and don't need it.

## Permissions

A small, coarse set, each mapped to a Tauri capability on desktop and enforced by the message API everywhere: `vault:read`, `vault:write`, `network:<hosts>`, `clipboard`, `open-external`, `link-picker`. There are no per-path scopes. The plugins tab shows a plugin's tier and permissions before it is turned on.

`link-picker` lets a page ask the user to choose a file to link to (`links.pick()`). The dialog is the app's own, the one of notes. The page learns what the user chose, or that they chose nothing: never the list of files, nor what is typed in it. A page may let the user type a web address there instead, and is then given that address. Keys the user presses in the page before the dialog has the focus are passed on to it by Rocky's own script in the page, and only real key presses are: a page that could press keys in the dialog would choose files on its own. `links.states()`, which tells whether links lead somewhere, needs `vault:read`: a page with it can already try to read each file. So does `links.embed()`, which gives the text that embeds a place of the page's own file in a Markdown note.

The page of a drawing in the vault is sent files without asking for them by name: those the user drops on it from the file tree or chooses with "Insert image from vault", and the images its file says its pictures came from (ADR-0038). While a file is dragged from the tree, the app covers the page and takes the drop itself, as a drag's events would go to the page.

A page hears of a followed link to a place in its file with the event `place` (`window.rocky.on("place", …)`), which has the part of the link after `#`.

## Allowing plugins (as Obsidian does)

- Plugins that ship with Rocky are turned on and off freely in the plugins tab of the settings dialog.
- Third-party plugins live in the vault, in `.rocky/plugins/<id>/`, so they travel with it and work on every platform their manifest allows. Rocky doesn't load them until the vault allows third-party plugins, a switch that starts off (Obsidian's restricted mode). After that, each plugin still starts off and is turned on one by one.
- Both the switch and the list of enabled plugins are workspace settings. A vault synced to another device arrives with the same plugins allowed and on, as an Obsidian vault does.
- Plugins are installed by copying their folder into the vault. There is no registry yet.

## Isolation

Built-in plugins run in the app's page, as React, so they share focus, keybindings, theming, snippets and drag and drop with the rest of the app. Heavy work in them runs in Web Workers (pdf.js already does), which is what keeps the window responsive.

Large libraries that Rocky doesn't control run as `sandboxed-ui` even when they ship with Rocky: the drawing (Excalidraw) and spreadsheet plugins. This exercises the frame host on real plugins and keeps their bugs away from the app's page and Tauri. Their scripts are megabytes, which a browser takes several times as long over when they are part of a `srcdoc` page. So the page of a plugin that ships with Rocky loads without them: once it has, the app sends them through the page's port, and the bridge runs them. (The hidden page that draws the pictures of drawings still has them inside.) The policy stays the same, and a plugin from the vault still has its scripts in its page.

A frame protects the app from what a plugin can **reach**, not from a plugin that **hangs**. WebKitGTK and WKWebView run frames on the app's main thread, so a frame stuck in a loop still freezes the window there. Only Chromium (WebView2) puts other-origin frames in their own process.

### Keeping a plugin's page in its frame

`network:<hosts>` means something only if a plugin without it can send nothing out. The frame's own Content-Security-Policy stops what its page fetches, but not the page leaving for another address with a note in it. So:

- **No other page loads in a frame.** The app's page carries `frame-src 'none'; object-src 'none'` as a `<meta>` in `apps/web/index.html` (also what the server serves) and `apps/tauri/index.html` (desktop and Android). Rocky builds every frame's page itself (`srcdoc`), which `frame-src` does not cover, so its own frames are unaffected; web page tabs on desktop are webviews, not frames. The browser then refuses the request before it is made, whichever permissions the plugin has. `csp` in the Tauri config stays `null`: Tauri adds script and style rules to a policy set there. A frame inherits the app page's policy, so a rule added to it also binds plugins, including those with a `network:` permission.
- **The bridge belongs to one page.** Calls go through a `MessagePort` that the page Rocky built hands over before any script of the plugin's runs. Rocky takes the first port only, and the port dies with its page, so a page that follows can't call the vault.
- **A second page closes the frame.** When the frame loads again, or what loaded is not the page Rocky built, Rocky removes the frame, drops the port and says so in the tab, with a button to open the plugin again. This includes a plugin that reloads itself, and a link to `#part`, which in a frame without an address leads to the app's own. A page that Rocky itself opens anew, because its file changed or its panel moved, does not count. Where the browser refuses the move and keeps the plugin's page (Firefox), nothing is closed.
- **WebRTC and inner frames are taken away** from the vault's plugins, since no policy that browsers apply covers WebRTC. A script ahead of the plugin's removes its constructors and any frame the plugin adds, whose page would have them again.

- **Frames don't hear each other.** Two frames can post messages to each other past Rocky, so a plugin that reads notes could hand them to one with a `network:` permission. The bridge drops, ahead of the plugin's own listeners, every message that is not from the app or the page itself.

The sandbox (`allow-scripts` alone) and the frame's policy already stop popups, forms, downloads, links to other windows, moving the app's page, beacons, sockets, workers, images, fonts, styles, media and prefetching. `apps/web/e2e/plugin-network.spec.ts` tries each against a local server, in Chromium and Firefox.

What stays open:

- **WebRTC, to a plugin that works at it.** The script above is a hurdle in the plugin's own page, not a wall: a shadow root written in the page's HTML, for one, can hold an inner frame it does not see.
- **Two plugins that work together** may find another way to signal, such as timing, or a file in the vault that one writes and the other reads.
- **`preconnect` and `dns-prefetch` hints.** No policy covers them. A browser may look up or connect to a host whose name holds a few bytes of a note. The tests' browsers follow neither hint, so this is not tested.
- **`open-external`.** An address opened in the browser can carry anything. A plugin with this permission can send data out, though the user sees the page open.
- **`network:<hosts>`** limits where a plugin sends data, not what it sends.
- **`vault:write`.** What a plugin writes in a note goes wherever the note goes, such as a synced folder. It can't write in `.rocky/`, so it can't give itself permissions.

## Considered Options

- **Every built-in in a frame, like third-party plugins:** looks like it isolates crashes, but on WebKit a frame shares the main thread, so it doesn't. It would cost a message bridge for focus, keys, theming and links, and a copy of CodeMirror in each frame.
- **Plugins in an app-wide folder instead of the vault:** keeps code off synced vaults, but plugins would not follow the vault to the web or the server.
- **Building `trusted-worker` now** (a sidecar program or a WASM runtime): there is no plugin that needs it yet, and a sidecar is desktop only.
- **Asking for consent again on each device:** safer on synced vaults, but the user chose Obsidian's per-vault model.

## Consequences

- Image, code, PDF, Markdown notes and templates are built-in plugins in the app's page. Image, code, PDF and templates are on in a new vault. A vault that has a saved list of enabled plugins keeps it, so a later built-in is off there until the user turns it on.
- A setting in a manifest is a `boolean`, a `choice` or a line of `text`, which is its default when left blank.
- The core itself fills in a template's marks (`crates/rocky-core/src/template.rs`), as it alone knows how each format holds text. The templates plugin contributes the command and the folder setting. Drawings and spreadsheets are `sandboxed-ui` plugins.
- Rocky's own tools (file tree, search, backlinks, outline), commands, keybindings and workspace settings are contributions of a built-in `core` plugin that is always on and has no switch, so there is no hard-coded tool or command list. A tool in a manifest names a built-in `view` to show (declarative tier); a command names the built-in command it `runs`.
- A keybinding can name the `platforms` it counts on. Ctrl+T and Ctrl+W open and close a tab only outside the web, where a browser keeps them for its own tabs. The zoom's count on the desktop only. `Mod` is Ctrl, but only Cmd on macOS, where Ctrl with a letter edits text (Ctrl+H, E, T and K).
- The user can change, remove or reset the shortcut of any command, in the Shortcuts tab of the settings. The choices are in `.rocky/settings.json` under `shortcuts`, by command id, with `null` for a removed one; `sidebarShortcuts`, from before, is still read. They win over every key that plugins contribute, and are heard before what has the focus. A keybinding has a `scope`: `app`, `editor` (a note's text) or `tree` (a row of the file tree).
- A page in a frame has the keyboard to itself, but for the keys of a few commands, such as opening and closing a tab and the zoom (a drawing keeps those, as it zooms with the same keys): the script Rocky puts ahead of the plugin's hands those to the app, only when the user pressed them. A page that may use the link picker listens to Ctrl+K; when the user gave Insert link another key, the same script turns that key into Ctrl+K.
- The plugins tab replaces any per-feature toggles. A profile (CONTEXT.md) writes the enabled list once.
- A malicious synced vault can turn on its own third-party plugins. A frame limits what they can reach, but on WebKit it can still freeze the window.
- A registry and per-device consent can come later without changing the manifest.
