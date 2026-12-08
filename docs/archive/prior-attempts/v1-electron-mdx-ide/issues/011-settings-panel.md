# Settings Panel

## What to build

A settings panel accessible via the command palette or a gear icon. It renders as a tab in the editor area. A schema registry defines all built-in settings with their type, default value, and description. The UI renders each setting as a form control (toggle for booleans, text input for strings, number input for numbers, dropdown for enums). Changes are written to `.rocky/settings.json` immediately (no save button). Settings are resolved by layering: default values from the schema → vault-level overrides from `.rocky/settings.json`. The Zustand settings store provides `get(key)`, `set(key, value)`, and `onChange(callback)` for other modules to react to setting changes.

Tests cover: schema definition and validation, layered merge resolution, read/write round-trip, onChange subscription dispatch.

## Acceptance criteria

- [ ] Settings panel opens as a tab (via command palette or toolbar gear icon)
- [ ] Panel displays a scrollable list of settings grouped by category (Editor, Terminal, Theme, General)
- [ ] Each setting shows its label, description, and current value as a form control
- [ ] Changing a setting value immediately writes it to `.rocky/settings.json`
- [ ] Schema registry defines: `key`, `type` (string/boolean/number/enum), `default`, `description`, `category`
- [ ] Settings resolution: schema default → vault override. If a key is not in `.rocky/settings.json`, the default is used.
- [ ] `settings.get(key)` returns the resolved value
- [ ] `settings.set(key, value)` writes the override and notifies subscribers
- [ ] `settings.onChange(key, callback)` fires callback on value change
- [ ] Built-in settings for MVP:
  - `editor.fontSize` (number, default 14)
  - `editor.fontFamily` (string, default "monospace")
  - `editor.tabSize` (number, default 4)
  - `terminal.shell` (string, default `$SHELL`)
  - `theme` (enum: "light" | "dark", default "dark")
  - `editor.wordWrap` (boolean, default false)
  - `editor.minimap` (boolean, default false — reserved, not functional in MVP)
- [ ] Invalid values (wrong type, out-of-range) are rejected with a toast error and the field reverts to the last valid value

## Blocked by

- docs/issues/002-vault-system.md
