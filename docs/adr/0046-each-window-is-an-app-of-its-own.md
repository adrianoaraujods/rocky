---
status: accepted
---

# Each window is an app of its own, on the shell's one vault

On the desktop, "Open in new window" in a file's menu opens a window beside the main one. It has a main zone and nothing else: no ribbon, no sidebars.

**Each window has its own webview and runs the whole app in it.** They share what the shell has: one open vault, watched once, whose changes go to every window. Pages tell each other the rest with messages that the shell passes on, in the order they were sent (`WindowsHost` of `@rocky/client/windows`; the messages are in `packages/app/src/windows/messages.ts`).

- **The main window leads.** It alone opens vaults, writes the settings and the layout, and has the tools. Another window starts by asking it what to show (`join`). A command that needs a sidebar, a dialog of the vault or a tool brings the main window forward and runs there.
- **Settings, theme and zoom are one for all.** A change in any window shows in all of them.
- **A save says what text it was made on**, and the shell refuses it when the file has another by then. The editor merges its edits into the newer text, as for a change on disk, and saves again. So two windows can type in one note, and neither writes over the other.
- **Files move in one window at a time.** Before a rename or move, every window saves what it has there and then holds its saves; afterwards all of them follow the files. The main window keeps the queue.
- **Closing the main window or the vault closes the others**, which save first. The rule and the dialog are those of [ADR-0033](0033-the-app-draws-its-window-frame.md), asked once for all windows. Closing the last tab of another window closes that window.
- **The windows are in the vault's `layout.json`** (`windows`), each with its panels, tabs, size and place, and open again with the vault. One that the user closed is not kept. A window whose files are all gone opens with a New tab. Devices that can have only one window keep the entry as they read it.

A terminal's shell belongs to the window that started it, and ends when that window closes.

## Limits

- Wayland does not tell a window where it is, nor lets it choose, so only its size comes back there. It also decides whether a window may come forward: it can refuse.
- A binary file, such as a spreadsheet, is saved whole. When two windows edit one at the same moment, the later save wins.
- The web and Android have one window, and the menu item is not shown there.

## Considered Options

- **`window.open` and React portals, one app drawing in every window:** edits would need no merging, but the editor, the pointer code and the dialogs all use the global `document` and `window`, and one busy window would stall all of them. It also depends on what each system's web engine allows a page to open.
- **A lock, so that a note is edited in one window at a time:** the user would have to know which window has it. Changes on disk are merged already, and this is the same case.
- **The shell keeps the text of every open note:** a second copy of what the editor has, to be kept right through each key pressed.
