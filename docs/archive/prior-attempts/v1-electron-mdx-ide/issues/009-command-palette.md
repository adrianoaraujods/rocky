# Command Palette

## What to build

Press Ctrl+Shift+P to open a fuzzy-search overlay in the center of the window. The overlay lists all registered built-in commands (open file, save, toggle view mode, toggle terminal, open settings, close vault, open folder). Typing filters the list via fuzzy matching. Pressing Enter on a selected command dispatches it. Escape closes the overlay without action. Commands are registered from Zustand stores via a central command registry. The overlay is a React portal rendered above all other content.

Tests cover: fuzzy search filtering, command dispatch, keyboard navigation (arrow keys + enter), and command registry add/remove lifecycle.

## Acceptance criteria

- [ ] Ctrl+Shift+P opens the command palette overlay
- [ ] Overlay is centered, semi-transparent backdrop, keyboard-focused on open
- [ ] Typing filters the command list via fuzzy string matching (score-based, not exact prefix)
- [ ] Arrow keys navigate the filtered list; Enter dispatches the selected command
- [ ] Escape closes the overlay without dispatching
- [ ] Clicking outside the overlay also closes it
- [ ] Built-in commands registered: Open File, Save, Close Tab, Toggle Live Preview, Toggle Reading View, Toggle Terminal, Open Settings, Open Folder as Vault, Close Vault, Toggle Theme
- [ ] Command registry API: `registerCommand(id, label, handler)` and `unregisterCommand(id)`
- [ ] Commands can optionally show a keyboard shortcut hint next to the label
- [ ] Dispatched commands that require confirmation (e.g., Close Vault with dirty files) trigger the appropriate dialog

## Blocked by

- docs/issues/004-codemirror-editor.md
