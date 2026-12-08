# Search Across Vault

## What to build

A search panel (Ctrl+Shift+F) opens in the sidebar (replacing the file tree) or as a panel overlay. The user types a query, and Rocky searches all files in the vault for matching text. Results are displayed in a list grouped by file, with matching line snippets and line numbers. Clicking a result opens the file in the editor at the matched line. The search debounces input (300ms) and uses Node.js `readFile` + `includes` (or a simple regex) for matching — no index needed for MVP. Binary files and `.rocky/` config files are excluded by default. The search panel can be dismissed with Escape, which returns focus to the editor.

Tests cover: search query execution, result grouping by file, line number accuracy, binary file exclusion, and debounce timing.

## Acceptance criteria

- [ ] Ctrl+Shift+F opens the search panel in the sidebar area
- [ ] A text input at the top of the panel accepts the search query
- [ ] Search debounces input with a 300ms delay before executing
- [ ] Results are displayed grouped by file path, with each match showing the line number and a snippet of surrounding text
- [ ] Clicking a result opens the file in the editor and scrolls to the matched line
- [ ] Binary files (.png, .jpg, .pdf, .woff, etc.) are excluded from search results
- [ ] `.rocky/` directory contents are excluded from search
- [ ] `node_modules/` and `.git/` are excluded
- [ ] Search is case-insensitive by default
- [ ] Results update in real time as the user types (debounced)
- [ ] Escape dismisses the search panel and returns focus to the editor
- [ ] If no results are found, the panel shows "No results found" message
- [ ] Large vaults (>1000 files) do not freeze the UI (search runs in chunks or via a Worker — design decision TBD within this issue)
- [ ] A toggle for "Use regex" appears next to the search input (default off)

## Blocked by

- docs/issues/004-codemirror-editor.md
