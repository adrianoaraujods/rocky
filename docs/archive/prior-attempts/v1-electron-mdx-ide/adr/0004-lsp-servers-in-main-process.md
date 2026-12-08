# ADR 0004: LSP Servers Spawned by Main Process

## Status

Accepted

## Context

Rocky needs to communicate with language servers (typescript-language-server, rust-analyzer, pylsp, etc.) via JSON-RPC over stdio. The renderer has `nodeIntegration: true` and could spawn these processes directly — that would be the simplest code path (one less IPC hop).

Two approaches:

1. **Renderer spawns directly** — the editor module calls `child_process.spawn('rust-analyzer')` in the renderer process, opens a stdio channel, and handles JSON-RPC messages. Simple, direct, no IPC overhead.

2. **Main process spawns, pipes to renderer** — the main process spawns the LSP server. The renderer sends JSON-RPC messages via `ipcRenderer.send()` to the main process, which forwards them over the server's stdin. Server stdout is read by the main process and forwarded back to the renderer via IPC.

The risk with approach 1 is event-loop starvation. Language servers process large files synchronously on their own thread (they are separate processes), but the Node.js stdio streams in the renderer still consume event-loop ticks for reading/writing. If a language server floods output (e.g., rust-analyzer re-analyzing a workspace on save), the renderer's event loop spends cycles pumping stdio data, which competes with:
- MDX compilation (Web Worker messages)
- CodeMirror 6 view updates (rendering on every keystroke)
- Terminal output rendering
- File watcher events from chokidar
- React reconciliation (state updates, re-renders)

In practice, VS Code routes LSP through a separate extension host process for exactly this reason — not isolation, but event-loop fairness. Since Rocky keeps extensions in the renderer, the LSP data stream is now the heaviest remaining candidate for event-loop interference.

Approach 2 moves the stdio pumping to the main process, which has a dedicated event loop not shared with the UI. The renderer sends/receives small IPC messages (JSON-RPC payloads), which are orders of magnitude cheaper than pumping raw stdio buffers.

## Decision

The Electron main process spawns all LSP servers. The renderer communicates with them via IPC:

1. Renderer calls `ipcRenderer.invoke('lsp:start', { serverName, rootUri })`
2. Main process spawns the server binary, holds a `ChildProcess` reference, and returns a channel ID to the renderer
3. Renderer sends JSON-RPC messages via `ipcRenderer.send('lsp:send', { channelId, message })`
4. Main process writes `message` to the server's stdin
5. Server writes to stdout → main process reads and forwards via `webContents.send('lsp:message', { channelId, message })`
6. On file close or vault switch, renderer calls `ipcRenderer.invoke('lsp:stop', { channelId })`

The main process maintains a registry of active server processes keyed by channel ID. It does not parse or interpret JSON-RPC messages — it is a transparent pipe.

## Consequences

### Positive

- LSP stdio I/O consumes main process event-loop cycles, not the renderer's
- Renderer stays responsive for typing, preview rendering, and terminal output even during workspace-wide re-analysis
- Main process can detect crashed/hung LSP servers and restart them independently
- Renderer crashes do not orphan LSP server processes (main process cleans up on `will-quit`)

### Negative

- Additional IPC plumbing: every LSP message has an extra hop through the main process
- Latency is slightly higher per message (IPC dispatch cost, typically < 1ms — negligible for LSP)
- Main process must hold state (server registry) that the renderer also needs (active servers list)

### Mitigations

- IPC messages are small JSON objects — serialization/deserialization cost is negligible compared to JSON-RPC parsing
- The main process registry exposes the active server list via `ipcRenderer.invoke('lsp:list')` for the settings panel

## Alternatives Considered

- **Renderer spawns directly**: rejected because stdio pumping competes with rendering and UX tasks on the renderer event loop. The simplicity gain is not worth the jank.
- **Shared worker / OffscreenCanvas thread**: technically possible but adds architectural complexity (shared memory, ownership of the stdio streams) without clear benefit over main-process routing.
