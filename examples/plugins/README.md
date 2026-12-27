# Example plugins

Third-party plugins for Rocky (ADR-0029). To try one, copy its folder into a vault's `.rocky/plugins/`, then in the vault's settings (Plugins tab) allow third-party plugins and turn the plugin on.

- `nfo-viewer`: a `declarative` plugin. Maps `.nfo` files to the built-in code view and adds a command and key.
- `vault-peek`: a `sandboxed-ui` plugin. A tool in a frame that reads a vault file through `window.rocky.vault.read` (it declares `vault:read`) and can probe what a frame can reach.

## New files of your own type

Give a document type `"create": { "text": "" }` to list it in the file tree's New file menu. `text` is what a new file holds, the file gets the type's first extension, and an optional `"icon"` is `file-text`, `shapes` or `sheet`.

## Writing a `sandboxed-ui` plugin

The manifest's `entry` (default `index.html`) is the frame's page. Rocky inlines the page's relative `<script src>` and `<link rel="stylesheet">` files, so ship plain scripts and styles (bundle modules into one file). The frame is sandboxed with `allow-scripts` only: it cannot submit forms, open popups, or use storage, cookies or the network except the hosts of its `network:` permission. It can't hold frames of its own or use WebRTC, and Rocky closes a plugin whose page reloads or goes to another address, including a link to `#part` of the page (scroll to it with a script instead). `window.rocky` offers `vault.read(path)`, `vault.readBytes(path)`, `vault.write(path, text)`, `vault.writeBytes(path, bytes)` (a `Uint8Array`), `clipboard.writeText(text)`, `shell.openExternal(url)` (each needs the matching permission), `links` and `on("init" | "theme" | "vault", handler)`.

- `links.pick(ready?, options?)` (permission `link-picker`) opens the app's link picker and answers with what the user chose, or `null`: `{ target, path, heading?, name }`. `target` is the link as a note writes it (`Ideas`), `path` is relative to the folder of the page's file, for a link that other apps follow too, and `heading` goes after `#`. What the user types from the call on goes to the picker. If the page has something to finish first, such as an edit, call it at once and pass the promise as `ready`: the picker opens when that is done, or not at all if it gives `false`. With `{ addresses: true }` as `options` the user can also type a web address, and the answer is then `{ address }`.
- `links.states(links)` (permission `vault:read`) says what each link, `[[Ideas]]` or a path, leads to: `"resolved"`, `"missing"`, `"ambiguous"`, or `null` for one that is not into the vault.
- `links.embed(place)` (permission `vault:read`) gives the text that shows a place of the page's file in a Markdown note (`![[Costs.xlsx#Budget!A1:C3]]`), with the file named as the vault's link setting says. `place` is what goes after `#`. It fails for a tool, which has no file.
- `init` and `theme` messages have the `theme` and `linkColors`: the app's colours for links in each of those states. `vault` says that files may have changed.
