# Example plugins

Third-party plugins for Rocky (ADR-0029). To try one, copy its folder into a vault's `.rocky/plugins/`, then in the vault's settings (Plugins tab) allow third-party plugins and turn the plugin on.

- `nfo-viewer`: a `declarative` plugin. Maps `.nfo` files to the built-in code view and adds a command and key.
- `vault-peek`: a `sandboxed-ui` plugin. A tool in a frame that reads a vault file through `window.rocky.vault.read` (it declares `vault:read`) and can probe what a frame can reach.

## New files of your own type

Give a document type `"create": { "text": "" }` to list it in the file tree's New file menu. `text` is what a new file holds, the file gets the type's first extension, and an optional `"icon"` is `file-text`, `shapes` or `sheet`.

## Writing a `sandboxed-ui` plugin

The manifest's `entry` (default `index.html`) is the frame's page. Rocky inlines the page's relative `<script src>` and `<link rel="stylesheet">` files, so ship plain scripts and styles (bundle modules into one file). The frame is sandboxed with `allow-scripts` only: it cannot submit forms, open popups, or use storage, cookies or the network except the hosts of its `network:` permission. It can't hold frames of its own or use WebRTC, and Rocky closes a plugin whose page reloads or goes to another address, including a link to `#part` of the page (scroll to it with a script instead). `window.rocky` offers `vault.read(path)`, `vault.readBytes(path)`, `vault.write(path, text)`, `vault.writeBytes(path, bytes)` (a `Uint8Array`), `clipboard.writeText(text)`, `shell.openExternal(url)` (each needs the matching permission) and `on("init" | "theme", handler)`.
