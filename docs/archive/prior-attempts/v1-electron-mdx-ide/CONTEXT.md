# Rocky

## Core Concepts

**Vault**
A root directory opened in Rocky. Contains all user files plus a `.rocky/` configuration directory. Single-root only (multi-root post-MVP). Modeled after Obsidian vaults.

**Source View**
Raw text editor mode. All lines show source text — no rendering. Regular CodeMirror 6 editor with syntax highlighting.

**Live Preview**
Inline rendered markdown/MDX output replaces source text on inactive lines. Active/cursor line shows raw source. Uses a separate React root for crash isolation.

**Reading View**
Read-only full rendering of compiled markdown/MDX. No cursor, no editor chrome.

**Extension**
Third-party code running in the renderer process. Shares the same V8 context as the IDE chrome. Has full Node.js access (`nodeIntegration: true`). No VS Code API compatibility — custom Rocky API.

**Extension Host**
The renderer process itself (since extensions run in the same context). No separate extension host process.

**Safe Mode**
Launch flag (`--safe-mode`) that skips loading all extensions. Lets user recover from a broken extension without process isolation.

**LSP Server**
A globally installed language server binary in PATH. Spawned by the Electron main process. Communicates with the renderer via IPC and JSON-RPC.

**MDX Compiler**
Web Worker wrapping `@mdx-js/mdx`. Compiles MDX source to a renderable function on file save. Caches output for live preview.

.rocky/
Vault-local config directory. Contains `settings.json`, `extensions.json`, `workspace.json`. Multiple files for clean diffs.

## Architecture

**Process Model**
- **Main process**: window management, spawns LSP servers, IPC routing
- **Renderer process**: React UI, CodeMirror 6 editor, MDX compilation worker, extensions
- Single renderer per window, no extension host isolation

**Security**
`nodeIntegration: true` — renderer has full Node.js/Electron API access. Power over isolation.

**Styling**
Tailwind CSS + CSS custom properties (`--bg-primary`, `--accent`, etc.). shadcn/ui component primitives. Sonner for toasts.
