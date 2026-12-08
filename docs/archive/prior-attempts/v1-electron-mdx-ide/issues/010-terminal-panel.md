# Terminal Panel

## What to build

A terminal panel at the bottom of the window that can be toggled open/closed (Ctrl+`). The Electron main process spawns a shell (bash/zsh/fish, defaulting to `$SHELL`) via node-pty. The renderer connects to it via IPC: keystrokes from xterm.js are sent to the main process and written to the pty stdin; pty stdout is received and rendered by xterm.js. The terminal supports resizing (pty dimensions update on panel resize), alternate screen (ncdu, vim, less), colour output, and copy/paste. Multiple terminal tabs are out of scope for MVP (single terminal instance).

Tests cover: pty spawn/kill lifecycle, keystroke forwarding, resize event propagation, and output rendering.

## Acceptance criteria

- [ ] Ctrl+` toggles the terminal panel open and closed
- [ ] When open, the terminal panel occupies a resizable bottom portion of the window (drag handle to resize)
- [ ] xterm.js is mounted in the panel and connected to a pty process
- [ ] The pty spawns the user's default shell (`$SHELL`) in the vault root directory
- [ ] Keystrokes in xterm.js are forwarded to the pty stdin via IPC
- [ ] Pty stdout is forwarded to xterm.js for rendering
- [ ] Terminal supports colour output (ls --color, grep --color, etc.)
- [ ] Terminal supports alternate screen (vim, less, htop render correctly)
- [ ] Resizing the terminal panel updates the pty dimensions accordingly
- [ ] Copy/paste works (Ctrl+Shift+C / Ctrl+Shift+V, or selection auto-copy)
- [ ] Closing the terminal panel does not kill the shell process — it continues running and output is buffered
- [ ] Reopening the terminal panel resumes displaying buffered output
- [ ] Closing Rocky kills the pty process cleanly
- [ ] Shell binary can be configured via `settings.json`: `terminal.shell` (defaults to `$SHELL`)

## Blocked by

- docs/issues/004-codemirror-editor.md
