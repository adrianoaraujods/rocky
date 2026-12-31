---
status: accepted
---

# Each window is an app of its own, on the shell's one vault

On the desktop, "Open in new window" in a file's menu opens a window beside the main one, and so does moving a tab out of every window. It has a main zone and nothing else: no ribbon, no sidebars.

**Each window has its own webview and runs the whole app in it.** They share what the shell has: one open vault, watched once, whose changes go to every window. Pages tell each other the rest with messages that the shell passes on, in the order they were sent (`WindowsHost` of `@rocky/client/windows`; the messages are in `packages/app/src/windows/messages.ts`).

- **The main window leads.** It alone opens vaults, writes the settings and the layout, and has the tools. Another window starts by asking it what to show (`join`). A command that needs a sidebar, a dialog of the vault or a tool brings the main window forward and runs there.
- **Settings, theme and zoom are one for all.** A change in any window shows in all of them.
- **A save says what text it was made on**, and the shell refuses it when the file has another by then. The editor merges its edits into the newer text, as for a change on disk, and saves again. So two windows can type in one note, and neither writes over the other.
- **Files move in one window at a time.** Before a rename or move, every window saves what it has there and then holds its saves; afterwards all of them follow the files. The main window keeps the queue. A window that opens joins between two moves, and the next one waits until it shows its tabs, so no file moves under it before it can follow.
- **Closing the main window or the vault closes the others**, which save first. The rule and the dialog are those of [ADR-0033](0033-the-app-draws-its-window-frame.md), asked once for all windows. Closing the last tab of another window closes that window.
- **The windows are in the vault's `layout.json`** (`windows`), each with its panels, tabs, size and place, and open again with the vault. One that the user closed is not kept. A window whose files are all gone opens with a New tab. Devices that can have only one window keep the entry as they read it.

A terminal's shell belongs to the window its tab is in, and ends when that window closes.

## Moving a tab

A tab is dragged to another window's strip, panel or panel's side, as inside one window, or out of all of them, which makes a new window. "Move to new window" and "Move to main window" in its menu, which are commands too, do the same by keyboard and by touch.

- **A tab is in exactly one window.** The window it goes to asks for it, opens it, and only then has the other close its own. When any step fails, it stays where it was and a notice says why.
- **Pending edits are saved first**, and a tab whose edits cannot be saved stays.
- **It goes with its state:** mode, place, selection and undo history, and a terminal with its running shell and output. The undo history of a drawing or a spreadsheet does not go, and a web page loads again.
- **Tools stay in the main window.** The only tab of an extra window has a window of its own already, so it does not move to a new one.

A page only gets the pointer's events of its own window, so there are two ways to follow a drag past its edge:

- **On Windows, macOS and X11** the page keeps the pointer while the button is down. The shell says which window is there, and the page tells that one, which draws where the tab would land.
- **On Wayland** no window may know what is under a pointer outside it. There the drag becomes the desktop's own at the window's edge (`tab_drag.rs`), and each page follows it with the events of the DOM. Not every drag is one from its start, because in WebKitGTK those are less reliable, and a drag inside one window works the same everywhere.

## Limits

- Wayland does not tell a window where it is, nor lets it choose, so only its size comes back there. It also decides whether a window may come forward: it can refuse.
- On Wayland the desktop has a tab's drag once it leaves the window. It does not say whether a drag was cancelled or let go outside every window, so Escape there can make a new window, and can also do nothing. Dropping the tab back where it was cancels the drag for sure. A new window opens where the desktop puts it, not at the pointer.
- Elsewhere, Rocky does not know of another app's window over its own: a tab dropped there goes to the Rocky window under it. Where two Rocky windows overlap, the one used last gets it.
- Dragging between windows is made for the mouse. By touch and keyboard, the menu does it.
- A drawing or a spreadsheet is saved whole, and cannot take in the edits of another window. When two windows edit one, the first to save wins: the save of the other is refused, and its page keeps its edits and says that the file changed. The user can then save over it.
- The web and Android have one window, and the menu item is not shown there.

## Considered Options

- **`window.open` and React portals, one app drawing in every window:** edits would need no merging, but the editor, the pointer code and the dialogs all use the global `document` and `window`, and one busy window would stall all of them. It also depends on what each system's web engine allows a page to open.
- **A lock, so that a note is edited in one window at a time:** the user would have to know which window has it. Changes on disk are merged already, and this is the same case.
- **The shell keeps the text of every open note:** a second copy of what the editor has, to be kept right through each key pressed.
