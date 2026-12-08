# LSP Client

## What to build

When the user opens a file with a supported language extension, the Electron main process spawns the corresponding language server binary (discovered from PATH). A JSON-RPC channel is established over IPC between the renderer and the main process, which transparently pipes messages to/from the server's stdio. The renderer receives diagnostics, which are shown as squiggly underlines in the editor gutter. The user can invoke go-to-definition (F12), hover info, and autocompletions (Ctrl+Space). Language servers are killed when all files of that language are closed.

Tests cover: server spawn/kill lifecycle, JSON-RPC message forwarding, diagnostic dispatch to CM6 gutter, and timeout/retry for slow server initialization.

## Acceptance criteria

- [ ] Main process spawns a language server on first open of a matching file extension (e.g., `.ts` → `typescript-language-server`, `.rs` → `rust-analyzer`, `.py` → `pylsp`)
- [ ] Spawned server is tracked by channel ID in a main-process registry
- [ ] Renderer sends JSON-RPC messages via IPC; main process writes them to server stdin
- [ ] Server stdout is read by main process and forwarded to renderer via IPC
- [ ] Diagnostics are displayed as squiggly underlines in the CM6 editor gutter
- [ ] Gutter shows error count and warning count per file
- [ ] F12 triggers go-to-definition; result opens the target file in a new tab and jumps to the definition line
- [ ] Hover on a token shows a tooltip with type information and documentation
- [ ] Ctrl+Space triggers autocompletion; completions appear in a popup list
- [ ] Completion selection inserts the chosen completion text
- [ ] Language server is killed when all files of that language are closed
- [ ] If the server crashes, main process restarts it (up to 3 times in 60 seconds, then surfaces an error in the gutter)
- [ ] Server's stderr is logged to the main process console for debugging

## Blocked by

- docs/issues/004-codemirror-editor.md
