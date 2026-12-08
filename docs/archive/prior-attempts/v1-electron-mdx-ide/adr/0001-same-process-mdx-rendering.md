# ADR 0001: Same-Process MDX Live Preview

## Status

Accepted

## Context

Rocky's differentiating feature is Live Preview for markdown and MDX files: inactive editor lines show compiled rendered output while the active line shows raw source text. For MDX specifically, the compiled output may include React components imported from separate `.tsx` files in the vault.

Two viable approaches exist:

1. **Iframe isolation** — render the compiled output in a hidden `<webview>` or `BrowserView` running in a separate process. The editor viewport receives static HTML via messaging. Safe, but imports require bundling into the iframe, state doesn't persist across navigation, and there's latency between the viewport and preview.

2. **Same-process virtual renderer** — mount a second `ReactDOM.createRoot()` in the same renderer process alongside the IDE chrome. Compiled MDX renders directly into the editor viewport as React elements. Imports resolve natively, state persists, and there is no cross-process messaging overhead. A broken component can crash the preview root but not the IDE if properly isolated.

Rocky runs with `nodeIntegration: true` — the renderer already has full Node.js access, so the isolation benefits of an iframe are partially moot (an MDX component can call `require('child_process')` regardless of rendering host). The cost of a second process (iframe) for what amounts to sandbox theatre against a non-sandboxed renderer is not justified.

## Decision

Use a same-process virtual renderer for MDX Live Preview. Specifically:

- Mount a separate `ReactDOM.createRoot()` on a dedicated DOM container for preview content. This root is distinct from the IDE chrome root.
- Wrap the preview root in a React error boundary that catches render exceptions.
- On render failure: unmount the preview root, re-render the affected lines as source text, and dispatch a warning toast via sonner.
- Imported MDX components resolve in the same V8 context — no module bundling or cross-process serialisation needed.

## Consequences

### Positive

- Imports from vault `.tsx` files work natively with zero additional infrastructure
- Live Preview updates are synchronous on save — no messaging latency
- Component state persists across cursor movements within the same file
- Simpler architecture than iframe with comparable safety (renderer is already unsandboxed)

### Negative

- A malicious or deeply buggy MDX component can still corrupt the preview root
- Memory pressure from heavy MDX components lives on the same heap as the IDE chrome — GC pressure can affect typing latency
- If the error boundary fails, the entire renderer crashes (same as any other renderer crash)

### Mitigations

- Render timeout wrapper: if a render exceeds 100ms, bail to source fallback and show a "Preview too heavy, click to re-enable" bar
- Proxy-wrapped imports: wrap component exports in try/catch proxies so individual broken elements render as red dashed boxes instead of crashing the whole preview
- Safe-mode flag (`--safe-mode`) applies to the whole renderer — if a vault contains a consistently crashing MDX file, the user can disable extensions and edit in Source mode

## Alternatives Considered

- **Iframe isolation**: rejected because the renderer is already unsandboxed (`nodeIntegration: true`). The iframe adds complexity without meaningful security benefit.
- **Side-pane preview only**: rejected because inline Live Preview is Rocky's core differentiator.
