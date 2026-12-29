---
status: accepted
---

# Storage backends, the self-hosted server and the fallback trash

A vault can live in three places, all behind one storage backend interface inside `rocky-core`, modelled on Typbase's `StorageBackend` (read, write, delete, list, stat, optional watch, plus move-to-trash):

1. **A folder on the device** (desktop, Android), through native filesystem access.
2. **The browser:** a real folder picked with the File System Access API (Chromium), or OPFS where that API is missing (Firefox). OPFS vaults clearly warn that the files live inside the browser and offer export.
3. **A self-hosted server** that runs `rocky-core` natively on its own disk (ADR-0016). The browser talks to it over HTTP and WebSocket, the same way the UI talks to the core over Tauri commands.

Deleting never destroys files (archived ADR-0008). Desktop uses the **OS trash** (the `trash` crate covers Windows, macOS and FreeDesktop). Android, browser and server vaults have no system trash, so files move to **`.rocky/trash/`** with their original path, and a Trash view restores them. A folder goes there whole or not at all: in a device folder it is renamed, which takes along names that are not UTF-8, broken links and files that may not be read; where it has to be copied (the browser, or a trash on another disk), anything that cannot be copied stops it before something is deleted. On Linux, a link to a folder that is on another disk than the OS trash goes to `.rocky/trash/` too: the `trash` crate never ends on one.

## Considered Options

- **The server only stores files, and the browser runs the core as WASM over HTTP:** a simpler server, but every page load re-indexes the vault over the network.
- **OPFS only on the web** (Typbase's default): works in every browser, but the files are hidden in the browser, which breaks "local files are the truth" when a real folder is available.
- **No server backend:** the driver wants to reach their vault from any browser.

## Consequences

- **Amends archived ADR-0001.** `.rocky/` no longer holds *only* derived state. It holds the derived vault index, user config (workspace settings, snippets) and the fallback trash. The principle stands: the notes and folders are the truth, and the index can always be rebuilt.
- The server (axum) authenticates a single user: a password from an environment variable, checked with argon2, giving a session cookie (`axum-login`, `tower-sessions`). HTTPS comes from the user's reverse proxy. Multi-user and OIDC come later.
- **The browser may lose the server and find it again** (a restart, a laptop that slept, a lost network). The events WebSocket is opened again, after a wait that grows to 30 seconds, and at once when the browser is online or the page is shown; the server beats on it every 20 seconds, so a dead one is noticed. While it is lost, nothing is written in the vault's files from open tabs: their text may be older than what is on the server. Such edits stay in their tabs as a failed save does. Once it is back, everything that shows is read again, unsaved edits are merged into it as those of two tabs are, and then saved. A page of a plugin whose file changed is opened anew, as always. A server that started again asks for the password, over the app, whose tabs are kept.
