# Vault System

## What to build

The user can open a folder as a Rocky Vault via a native folder picker. Rocky creates a `.rocky/` directory inside the chosen folder with `settings.json`, `workspace.json`, and `extensions.json` files. A chokidar file watcher monitors the vault for file changes, additions, and deletions. The Zustand vault store tracks the currently open vault path, its config, and exposes methods to read/write the config files with merge semantics (defaults + vault overrides).

Tests cover: config read/write/merge, chokidar event emission, and watcher lifecycle.

## Acceptance criteria

- [ ] "Open Folder as Vault" command opens a native directory picker
- [ ] `.rocky/` directory is created in the selected folder if it does not exist
- `.rocky/settings.json` is created with default values on first open
- `.rocky/workspace.json` is created with default values on first open
- `.rocky/extensions.json` is created with an empty extensions array
- Config files are read on vault open and merged with defaults (vault values win)
- Zustand store exposes: `vaultPath`, `config`, `settings`, `workspace`, `openVault(path)`, `closeVault()`, `updateSetting(key, value)`, `updateWorkspace(key, value)`
- Vault store persists workspace state on tab close and window close
- Chokidar watcher emits events for file add, change, unlink in the vault
- Watcher is started on vault open and stopped on vault close
- Closing and re-opening Rocky restores the last vault path from a global `~/.config/rocky/recent.json`
- Legacy config migrations: no migration logic needed yet (MVP assumes fresh vaults)

## Blocked by

- docs/issues/001-scaffold-window.md
