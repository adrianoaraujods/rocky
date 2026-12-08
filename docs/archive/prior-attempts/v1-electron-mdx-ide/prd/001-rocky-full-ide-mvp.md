# Rocky — A Full IDE with MDX Live Preview

## Problem Statement

Developers and knowledge workers today face a choice between two tool categories: powerful code editors (VS Code, JetBrains) that have poor markdown rendering, and rich document editors (Obsidian, Notion) that have poor code editing. Neither category handles MDX — a format that embeds interactive React components inside markdown — in a native editing context.

A user writing technical documentation, interactive tutorials, or literate programming documents in MDX must either:
- Use VS Code with a preview pane that is detached from the editing experience
- Use Obsidian and lose language server protocol (LSP) features like go-to-definition and diagnostics
- Hop between both tools

Rocky eliminates this gap by combining the full IDE capabilities of VS Code with the inline Live Preview paradigm of Obsidian.

## Solution

Rocky is an Electron-based full IDE that:
- Opens a local folder as a **Vault**, with a `.rocky/` configuration directory
- Provides a CodeMirror 6 editor with Shiki syntax highlighting for all programming languages
- Connects to globally installed LSP servers for go-to-definition, completions, diagnostics, and hover information
- Renders markdown and MDX files with **Live Preview** — inactive lines show compiled output, the active line shows source text — using a same-process virtual renderer with a separate React root and automatic crash fallback
- Offers three view modes: Source (raw text), Live Preview (inline rendering), Reading View (full-screen read-only render)
- Ships an integrated terminal (shell in a panel via xterm.js + node-pty)
- Uses Tailwind CSS + shadcn/ui for the UI layer
- Runs on Linux as an AppImage (macOS/Windows later)
- Extensions run in the renderer process with full Node.js access (`nodeIntegration: true`)

## User Stories

1. As a developer, I want to open any folder on my machine as a Vault, so that Rocky immediately shows me its file tree and gives me a workspace to work in.
2. As a developer, I want to see a Welcome screen when I launch Rocky without an open vault, so that I can quickly open a recent vault or select a new folder.
3. As a developer, I want a file explorer tree view of my vault, so that I can navigate files and folders.
4. As a developer, I want to open files from the tree view and have them appear as tabs, so that I can switch between open files quickly.
5. As a developer, I want CodeMirror 6 syntax highlighting for all major programming languages via Shiki, so that my code is readable.
6. As a developer, I want LSP-powered go-to-definition, so that I can navigate my codebase efficiently.
7. As a developer, I want LSP-powered autocompletions, so that I can write code faster.
8. As a developer, I want LSP-powered hover information, so that I can inspect types and documentation without leaving the editor.
9. As a developer, I want LSP-powered diagnostics (errors and warnings inline in the gutter), so that I catch bugs as I type.
10. As a developer, I want a Command Palette that can run any editor command, so that I never need to memorize keyboard shortcuts.
11. As a developer, I want to search across all files in my vault by text content, so that I can find what I need quickly.
12. As a technical writer, I want to open a markdown file and see it rendered inline with Live Preview, so that I can see how my document looks while still editing the source.
13. As a technical writer, I want to toggle between Source view, Live Preview, and Reading View, so that I can choose the editing mode that suits my task.
14. As a technical writer, I want to open an MDX file and see its React components rendered inline in Live Preview, so that I can visually compose interactive documentation.
15. As a techincal writer, I want to see MDX files re-render automatically when I save changes to imported component files in the vault, so that my preview is always up to date.
16. As a developer, if a broken React component in an MDX file crashes the Live Preview, I should see the source text fallback with a warning rather than losing the whole editor, so that I can fix the component.
17. As a developer, I want an integrated terminal panel that opens my default shell (bash/zsh/fish), so that I can run build commands, scripts, and git operations without leaving Rocky.
18. As a developer, I want to toggle the terminal panel open and closed, so that I control my screen real estate.
19. As a developer, I want to configure Rocky's behaviour through a Settings panel, so that I can customise fonts, theme, and editor preferences.
20. As a developer, I want my vault-level settings stored in `.rocky/settings.json`, so that they are portable and version-controllable alongside my project.
21. As a developer, I want my workspace state (open tabs, window position) persisted to `.rocky/workspace.json`, so that I resume exactly where I left off.
22. As a developer, I want to switch between light and dark theme, so that I can work comfortably in different lighting conditions.
23. As a developer, I want to resize and reposition the editor panels, file explorer, and terminal, so that I can arrange my workspace as I like.

## Implementation Decisions

### Modules

The implementation is organised into these modules:

1. **Vault** — Reads and writes `.rocky/` config files (settings, workspace state, extensions). Encapsulates chokidar-based file watching for live-reloading config and detecting vault changes. Provides a `watch()` stream that other modules (file explorer, MDX compiler) subscribe to.

2. **Editor** — CodeMirror 6 setup with Shiki syntax highlighting extension. Handles view modes: Source (plain text), Live Preview (custom decorations that render compiled HTML on inactive lines), Reading View (full document render, no cursor). Provides decorations that the MDX compiler module hooks into.

3. **LSP Client** — JSON-RPC client that communicates with language servers spawned by the Electron main process. Manages server lifecycle (connect on file open, disconnect on file close). Routes diagnostics to the editor gutter, completions to the autocomplete widget, and hover to the tooltip widget.

4. **MDX Compiler** — Web Worker wrapping `@mdx-js/mdx`. Accepts MDX source text and a components map of imported React components. Returns a renderable `ReactNode` that feeds into the Live Preview decorations in the Editor module. Caches compiled output per file. Emits recompilation on file save events from Vault's `watch()`.

5. **Live Preview Engine** — Same-process virtual renderer that mounts a separate `ReactDOM.createRoot()` for preview content. Receives compiled MDX output from the MDX Compiler and renders it into the editor viewport as line decorations for inactive lines. Wraps the preview root in an error boundary: if render throws, fall back to source text display and dispatch a warning toast via sonner.

6. **Terminal** — xterm.js frontend connected to a node-pty process spawned by the Electron main process. Communicates via IPC. The renderer sends keystrokes, receives output streams. Configurable shell binary (default `$SHELL`).

7. **Settings** — Schema registry for built-in settings. Layered resolution: default values → vault-level `.rocky/settings.json` → user-level config (future). Provides `get(key)`, `set(key, value)`, and `onChange(callback)` for reactive UI.

8. **Command Palette** — Fuzzy-search overlay that indexes all registered commands from built-in features. Dispatches commands on selection. Keyboard-triggered (Ctrl+Shift+P).

9. **Welcome** — Landing screen shown on first launch or when no vault is open. Shows recent vaults, an "Open Folder as Vault" button, and version info.

10. **Electron Shell** — Main process entry. Window creation, native menu (with keyboard accelerators for system commands), IPC handlers for LSP spawning, terminal pty, file dialogs, and safe-mode detection.

### Key Architectural Decisions

- **Live Preview uses a separate React root** to isolate MDX rendering crashes from the IDE chrome. A wrapping error boundary catches render failures and falls back to source text display with a toast warning. This avoids process isolation while providing crash resilience.
- **MDX compilation runs in a Web Worker** to avoid blocking the UI thread on save. The worker is long-lived and reuses the `@mdx-js/mdx` compiler instance across compilations.
- **LSP servers are spawned by the Electron main process**, not the renderer, to keep the renderer event loop responsive. Communication happens over IPC channels tunnelling JSON-RPC messages.
- **Settings are layered** — a `settings.schema.ts` defines defaults. The Vault module loads `.rocky/settings.json` on vault open and emits change events. All modules read through the Settings module rather than directly from the file.

## Testing Decisions

### Philosophy

Tests verify external behaviour, not implementation details. Each test sets up a module in its real configuration, exercises its public API, and asserts on observable outcomes. Mocks are used only at process boundaries (filesystem, IPC, subprocess) — no mocking of internal module state or intermediate function calls.

### Modules to Test

| Module | Test approach | What to test |
|---|---|---|
| **Vault** | Integration | Reading/writing `.rocky/*.json` config, file-watch callback dispatch, merge semantics (default + vault settings) |
| **MDX Compiler** | Unit + Integration | Compile plain markdown → React element, compile MDX with component imports, cache invalidation on recompile, error handling for malformed source |
| **LSP Client** | Unit (with IPC mock) | Connect/disconnect lifecycle, JSON-RPC message serialization, diagnostic event dispatch, completion request/response |
| **Settings** | Unit | Default resolution, vault-override merge, `onChange` subscription dispatch, schema validation for known keys |
| **Live Preview Engine** | Integration | Separate root mount/unmount, error boundary catches render throw, fallback to source text display, toast on crash |
| **Terminal** | Unit (with pty mock) | Keystroke dispatch to pty, output stream to xterm.js renderer, resize event forwarding |

### Prior Art

No prior tests exist — this is a greenfield project. Each module test follows the pattern: arrange (set up module with test fixtures), act (call public API), assert (verify observable behaviour).

## Out of Scope

The following are explicitly out of scope for this PRD and the MVP:
- Extensions, extension API, extension marketplace, and extension lifecycle
- Obsidian plugin compatibility
- VS Code extension API compatibility
- Git integration (any form)
- Debugger (DAP client or otherwise)
- Wikilinks (`[[wikilink]]`) and backlinks
- Multi-root vaults / workspaces
- Diff editor
- Remote development (SSH, containers, devcontainer)
- Code snippets / autocomplete customisation
- File logging (DevTools-only for MVP)
- Keybinding remapping UI (hardcoded defaults only)
- Internationalisation / localisation
- Accessibility (screen reader, high-contrast)
- Auto-update mechanism
- Print / export to PDF
- Split editor views
- Custom themes beyond default light/dark

## Further Notes

- The project uses pnpm as its package manager, Vite as its build tool, and Vitest for testing.
- UI components come from shadcn/ui (Radix primitives + Tailwind). Sonner handles toasts.
- State management across modules uses Zustand stores.
- The renderer runs with `nodeIntegration: true` — extensions and MDX components share the same V8 context as the IDE chrome.
- A `--safe-mode` flag skips extension loading for recovery from broken extensions (extensions themselves are post-MVP, but the flag is reserved).
- Packaging uses AppImage for Linux (no auto-update). macOS .dmg and Windows installer are post-MVP.
