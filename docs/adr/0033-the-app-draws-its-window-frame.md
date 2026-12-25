---
status: accepted
---

# The app draws its window's frame, unless the user wants the desktop's

With the header gone ([ADR-0032](0032-ribbon-and-one-row-of-tabs.md)), the desktop's title bar was the only row left above the tabs. On the desktop, Rocky's window now has no system title bar by default, and the user picks one of three frames, as in Obsidian:

- **Hidden** (default): the tabs are the top of the window. Minimise, maximise and close are in its top right corner, after the sidebar toggles, and what has no button in the top row and the ribbon moves the window. A little room beside the buttons is never filled by tabs, so there is always somewhere to take hold.
- **Rocky frame**: a title bar in Rocky's colours, with the open tab's name.
- **Native frame**: the desktop's own title bar.

A window as narrow as a phone has no row of tabs at its top, so Hidden shows Rocky's title bar there.

The choice belongs to the device, not to a vault: it is in `window.json` in the app's data folder, and the shell reads it before it makes the window. It takes effect when Rocky restarts, and the settings offer to restart at once.

## Considered Options

- **Changing the frame at once:** on Wayland the shell's window library sets up a window without a system frame only when it makes it, so a change would leave some desktops with two title bars or none.
- **A workspace setting:** a vault is shared between devices, and its window's frame would follow it to desktops where it does not fit.

## Consequences

- The shells' contract grows by `WindowHost` (`@rocky/client/window`). Without one (the web, Android) there are no controls and no setting.
- `packages/app` marks what moves the window with `data-tauri-drag-region`, an attribute that only Tauri's own script reads. Resizing from the edges is Tauri's too: its outer 5px belong to the window, not to what is drawn there.
- Closing the window keeps to the rule for closing a tab, whether Rocky's own button, the desktop's or a shortcut asks for it: pending edits are saved first. When some cannot be, or are not after 3 seconds, Rocky names them and asks whether to close anyway. So does restarting. Quitting in a way that closes no window (the macOS menu, the end of the session) does not ask.
- In a browser, the page has the browser ask before it is left with unsaved edits. When the page is hidden, as when a phone's app goes to the background, pending edits are saved at once.
