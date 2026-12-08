# View Mode Toggle

## What to build

A toggle bar above the editor (or in the editor toolbar area) shows three buttons: Source, Live Preview, and Reading. Clicking a button switches the current file's view mode. Source shows raw CM6 editor with syntax highlighting only. Live Preview is the inline rendered mode from issues 6 and 7. Reading View unmounts the editor entirely and renders the compiled output as a full-page scrollable document with no cursor, no line numbers, and no editor chrome. The view mode per file is persisted to `.rocky/workspace.json` so it is restored on vault reopen.

Tests cover: mode switching, Reading View mount/unmount, per-file mode persistence.

## Acceptance criteria

- [ ] A toggle bar with three buttons (Source / Live Preview / Reading) appears above the editor for markdown and MDX files
- [ ] For non-markdown files, the toggle bar is hidden (always Source mode)
- [ ] Clicking "Source" unmounts the preview React root and shows the raw CM6 editor
- [ ] Clicking "Live Preview" activates the inline rendering (inactive lines rendered, active line source)
- [ ] Clicking "Reading View" unmounts the editor entirely and shows the full compiled output as a scrollable document
- [ ] Reading View has no cursor, no line numbers, no gutter, no scrollbar beyond the document scroll
- [ ] Reading View text selection is enabled (user can select/copy text, but not edit)
- [ ] The current view mode for each file is saved to `.rocky/workspace.json`
- [ ] Reopening a file restores its last-used view mode
- [ ] Toggling between Live Preview and Reading View preserves scroll position within each mode
- [ ] Ctrl+Shift+V cycles through the three modes

## Blocked by

- docs/issues/006-markdown-live-preview.md
