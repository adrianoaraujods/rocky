# Markdown Compiler + Live Preview

## What to build

When the user opens a `.md` file in Live Preview mode (default for markdown files), a Web Worker wraps `@mdx-js/mdx` to compile the source on file save. A separate React root (distinct from the IDE chrome root) mounts in the editor viewport. Inactive lines display the compiled markdown output, while the active cursor line shows raw source text. The toggle between source and rendered content is handled by a custom CodeMirror 6 `ViewPlugin` that applies `Decoration.replace` based on cursor position. If the MDX compiler throws (e.g., malformed markdown), the preview falls back to source text and a sonner toast warns the user.

Tests cover: compiler output for plain markdown, compilation error handling, decoration application per line, and separate React root mount/unmount lifecycle.

## Acceptance criteria

- [ ] Opening a `.md` file activates Live Preview mode by default
- [ ] A Web Worker compiles markdown source via `@mdx-js/mdx` on file save
- [ ] Compiled output is cached in memory per file; re-compilation only happens on save
- [ ] A separate `ReactDOM.createRoot()` mounts a preview container in the editor viewport area
- [ ] Inactive lines show rendered markdown (headings, bold, lists, code blocks, images, links)
- [ ] The active cursor line shows raw source text (no rendering)
- [ ] Moving the cursor to a different line toggles which line shows source vs. rendered
- [ ] A custom CM6 `ViewPlugin` applies `Decoration.replace` to inactive lines
- [ ] If compilation fails (malformed markdown), a red banner toast appears via sonner and the file falls back to Source View
- [ ] Switching away from the `.md` tab and back restores the Live Preview state
- [ ] The preview root is unmounted when the user switches to Source View or closes the tab
- [ ] Reading View (full rendered page, no cursor) is accessible but tied to issue 8 for toggle UX

## Blocked by

- docs/issues/004-codemirror-editor.md
