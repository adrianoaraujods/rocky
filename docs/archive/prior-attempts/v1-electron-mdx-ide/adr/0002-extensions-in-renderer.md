# ADR 0002: Extensions Run in the Renderer Process

## Status

Accepted

## Context

Rocky's extension model determines the security posture, crash isolation, and API surface for third-party code. Three approaches exist:

1. **Separate extension host processes** — each extension (or group of extensions) runs in a spawned child process. Communicates with the renderer via IPC. Crash isolation guaranteed, but adds process overhead, IPC latency on every API call, and complex lifecycle management.

2. **In-renderer execution** — extensions run in the same V8 context as the IDE chrome and React UI. Maximum API power (direct DOM access, same memory heap, synchronous calls). No process overhead. A crash or infinite loop in an extension takes down the entire renderer.

3. **vm.createContext() sandbox** — extensions run in a V8 isolate within the same process. Prevents infinite loops via timeout watchdog, but API access is restricted and debugging extension code is harder.

Rocky's design philosophy prioritises user power over safety (`nodeIntegration: true`, no iframe isolation for MDX). A separate extension host process would be architecturally inconsistent — the renderer already has full Node.js access, so the marginal safety gain from process isolation for extensions is undermined by the fact that any MDX file can already call `process.kill()`. The cost of IPC marshalling for every extension API call is not justified when the renderer is already unsandboxed.

The `--safe-mode` flag provides a recovery mechanism: if an extension causes repeated crashes on startup, the user launches with `--safe-mode`, the main process detects the flag, and no extension code is loaded into the renderer.

## Decision

Extensions run directly in the renderer process, sharing the same V8 context as the IDE chrome and React UI. They have access to:
- Full Node.js/Electron APIs (`nodeIntegration: true`)
- The DOM and React component tree
- A custom Rocky API object injected at startup
- The Zustand state stores

The main process remains the crash-safe orchestrator: it tracks renderer crashes and offers `--safe-mode` as a recovery path.

## Consequences

### Positive

- Extensions have maximum power — no IPC marshalling, no API subset, no sandbox restrictions
- Extension lifecycle is trivial: `require()` the extension entry point during startup
- No process spawn overhead per extension
- Consistent with the existing `nodeIntegration: true` security model

### Negative

- One extension crash = full renderer crash = IDE window gone
- An extension with an infinite loop or memory leak blocks the UI thread directly
- No isolation between extensions — extension A can mutate extension B's state
- Debugging which extension caused a crash requires logging or bisection

### Mitigations

- `--safe-mode` launch flag: main process loads but skips all extension loading. Renderer boots with zero extension code. User can remove the broken extension via the filesystem or a minimal built-in extension manager.
- Main process tracks crash count on startup. After N consecutive crash-on-startup cycles with extensions enabled, Rocky auto-launches in safe mode on the next attempt and prompts the user.
- Each extension's activation function is wrapped in a try/catch with a timeout (e.g., 5 seconds). If activation throws or hangs, the extension is deactivated and a notification is shown.
- Extensions are loaded from a well-known directory (`~/.config/rocky/extensions/` and/or the vault's `.rocky/extensions/`), making manual removal straightforward.

## Alternatives Considered

- **Separate extension host processes**: rejected as architecturally inconsistent — the renderer is already unsandboxed, so process isolation for extensions provides illusory safety at the cost of IPC overhead.
- **vm.createContext() sandbox**: rejected because it restricts API access and complicates debugging. The timeout watchdog alone is not worth the loss of power.
