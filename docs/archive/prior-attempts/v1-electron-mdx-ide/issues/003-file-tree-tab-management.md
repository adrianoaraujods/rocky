# File Tree + Tab Management

## What to build

A sidebar panel displays a tree view of the vault's file system. Users can expand/collapse directories, click a file to open it in a new tab, and close tabs. Tabs track filename, path, and whether the file has unsaved changes. The tab state is persisted to `.rocky/workspace.json` so reopening Rocky restores open tabs. The file tree reacts to chokidar events: newly created files appear, deleted files disappear, and renamed files update in place.

The tree and tabs integrate with the editor (issue 4) — clicking a file in the tree opens it in the editor. Closing a tab removes it from the editor.

Tests cover: tree rendering, tab open/close lifecycle, workspace persistence round-trip, and chokidar event reaction.

## Acceptance criteria

- [ ] Sidebar panel shows a tree view of the vault root directory
- [ ] Directories are expandable/collapsible with click
- [ ] Clicking a file in the tree opens it in a new tab and focuses the editor on it
- [ ] Clicking an already-open file focuses its existing tab (no duplicate tabs)
- [ ] Tabs show filename and an "x" close button
- [ ] Closing a tab removes it from the editor and the tab bar
- [ ] If the active tab is closed, the next tab to the left becomes active
- [ ] Closing the last tab shows an empty editor area
- [ ] Tab state (open files, active tab index) is saved to `.rocky/workspace.json`
- [ ] On vault open, tabs are restored from workspace state
- [ ] Creating a file in the vault (via terminal or external) adds it to the tree in real time
- [ ] Deleting a file removes it from the tree and closes any open tab for that file
- [ ] Dirty indicator (dot or asterisk) appears on tabs when file has unsaved changes
- [ ] Zustand store exposes: `openFiles[]`, `activeFile`, `openFile(path)`, `closeFile(path)`, `setActiveFile(path)`

## Blocked by

- docs/issues/002-vault-system.md
