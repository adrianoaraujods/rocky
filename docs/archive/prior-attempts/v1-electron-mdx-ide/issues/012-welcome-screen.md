# Welcome Screen

## What to build

When Rocky launches with no vault open (first launch, or after closing a vault), a welcome screen is shown instead of the file tree + editor layout. It displays a centered landing page with: app logo/name, "Open Folder as Vault" button, a list of recently opened vaults (from `~/.config/rocky/recent.json`), and version info. Clicking a recent vault opens it. Each recent vault shows its path and last-opened timestamp. The list supports removing a vault from the recent list via a small "x" button. On first-ever launch, the recent list is empty and a short onboarding hint is shown ("Rocky is a full IDE with markdown and MDX live preview. Open a folder to get started.").

Tests cover: first-launch detection, recent vault persistence (add/remove/list), welcome-to-editor transition.

## Acceptance criteria

- [ ] Welcome screen is shown when no vault is open (on first launch and after closing vault)
- [ ] "Open Folder as Vault" button triggers the native directory picker
- [ ] Recent vaults list shows up to 10 entries, each with folder path and last-opened date
- [ ] Clicking a recent vault opens it (same as Open Folder flow)
- [ ] Each recent vault entry has an "x" remove button that removes it from the list
- [ ] After selecting or opening a vault, the welcome screen is replaced by the file tree + editor layout
- [ ] On first-ever launch (no `~/.config/rocky/recent.json` exists), an onboarding hint paragraph is displayed
- [ ] Recently opened vaults are saved to `~/.config/rocky/recent.json` (global, not per-vault)
- [ ] `recent.json` stores an array of `{ path: string, lastOpened: ISO timestamp }`
- [ ] Closing the welcome screen (Ctrl+W) without opening a vault closes the window (app quits)

## Blocked by

- docs/issues/002-vault-system.md
