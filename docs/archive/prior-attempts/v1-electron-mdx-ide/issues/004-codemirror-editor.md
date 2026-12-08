# CodeMirror Editor (Source View)

## What to build

The main content area mounts a CodeMirror 6 editor when a file tab is active. Shiki provides syntax highlighting via the `@codemirror/lang-*` and Shiki CM6 integration. Basic editor features work: text editing, line numbers, selection, copy/paste, undo/redo, bracket matching. Keyboard shortcuts for save (Ctrl+S), close tab (Ctrl+W), and editor-specific commands are wired. Opening a binary or unsupported file shows a placeholder message instead of the editor.

The editor integrates with the tab management store from issue 3 — changing tabs swaps the editor content. Saving writes the file to disk and clears the dirty indicator.

Tests cover: editor mount/unmount, content loading from file, save round-trip, dirty state tracking, and Shiki highlighting for supported language extensions.

## Acceptance criteria

- [ ] CodeMirror 6 is mounted in the content area when a file tab is active
- [ ] File content is loaded into the editor on tab switch
- [ ] Shiki syntax highlighting is applied for: TypeScript, JavaScript, JSON, CSS, HTML, Markdown, MDX, Rust, Python, YAML, TOML
- [ ] Line numbers are displayed in the gutter
- [ ] Bracket matching highlights matching brackets on cursor proximity
- [ ] Undo/redo history is per-file and preserved until the tab is closed
- [ ] Ctrl+S saves the current file to disk and clears the dirty indicator
- [ ] Ctrl+W closes the current tab
- [ ] Dirty indicator (dot on tab) appears when the editor content differs from the file on disk
- [ ] Switching tabs preserves each tab's undo history and cursor position
- [ ] Opening a binary file (e.g., .png, .pdf) shows a "Cannot display file" message instead of the editor
- [ ] Unsaved changes prompt on close-tab if file is dirty (unless it was the last tab)
- [ ] Opening a new file in the same tab replaces content (no duplicate editors)

## Blocked by

- docs/issues/003-file-tree-tab-management.md
