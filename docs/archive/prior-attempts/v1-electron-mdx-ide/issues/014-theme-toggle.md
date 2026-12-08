# Theme Toggle

## What to build

Rocky ships with two themes: light and dark. Each theme is a CSS custom properties file defining the full colour palette (`--bg-primary`, `--bg-secondary`, `--accent`, `--text-primary`, `--text-secondary`, `--border`, `--error`, `--warning`, `--success`, `--editor-bg`, `--editor-text`, etc.). The current theme is stored in `.rocky/settings.json` under the `theme` key. Toggling themes (via command palette, settings panel, or a Ctrl+K Ctrl+T shortcut) applies the new palette immediately without a page reload. The CodeMirror editor theme updates to match. All shadcn/ui components pick up the custom properties automatically.

This is the final issue because it touches the full stack (config, settings store, CSS, editor, UI) but is trivial in scope — a good capstone for the MVP bootstrap series.

## Acceptance criteria

- [ ] Light and dark theme CSS files define the full custom property palette
- [ ] Default theme is dark
- [ ] Theme is read from `.rocky/settings.json` on vault open and applied immediately
- [ ] Changing the theme in the settings panel updates the UI in real time
- [ ] Changing the theme via command palette ("Toggle Theme" or "Set Theme: Light" / "Set Theme: Dark") updates the UI in real time
- [ ] Ctrl+K Ctrl+T toggles between light and dark
- [ ] CodeMirror 6 editor theme switches to match the selected theme (background, text, selection, gutter, cursor colours)
- [ ] The theme value is persisted to `.rocky/settings.json` on change
- [ ] Themes are CSS custom properties on `:root` — no runtime CSS injection required (switch `data-theme` attribute on `<html>`)
- [ ] shadcn/ui components (Button, Dialog, Select, etc.) use the custom properties and respond to theme changes without additional styling

## Blocked by

- docs/issues/011-settings-panel.md
