---
status: accepted
---

# A ribbon, one row of tabs, and no app header

Amends [ADR-0028](0028-zones-panels-and-sidebars.md), whose zones, panels and permanent tools stay as they are. What changes is where the window shows them.

The window had a header (the app's name, Back, Forward and the theme), then the tabs, then each tab's own bar: three rows before any content. Each sidebar also had a 24px handle on its edge, beside the rail of its tabs. Now:

- **The ribbon** runs down the window's left side and never goes away. From the top: the left sidebar's toggle, the tabs of the left sidebar's panels, and the actions on the whole app (command palette, Trash, theme, workspace settings, Switch vault). Choosing a tool in it while the sidebar is collapsed expands the sidebar.
- **The tabs are the top row of the window.** There is no header above them. The left sidebar's panels have a title there, as their tabs are in the ribbon; the right sidebar's tabs run along its top, like those of the main zone, instead of down its side.
- **A button after the last tab opens a New tab**, in every row of tabs of the main zone.
- **Toggles replace the edge handles.** The left sidebar's is in the ribbon. The others are in the window's top right corner, over the end of whichever tab strip reaches it, so each stays in place when its sidebar collapses. An edge without a sidebar has no toggle.
- **Back and Forward are in the bar of every content tab**, before the file's location, and in a New tab. They still go through one history for the whole vault. A web page keeps its own.
- **On a phone** the ribbon is inside the left sidebar's drawer, and Insert link is in the phone's bar.

## Considered Options

- **A ribbon beside the left sidebar's own tabs, as in Obsidian:** both would list the same tools. Making the ribbon the place of those tabs keeps dragging, reordering and extra instances working in it.
- **Keeping the handles besides the toggles:** two controls for one thing, and 24px lost on every edge.

## Consequences

- The left sidebar's tab strips are outside its panels in the DOM. What looks for a panel's strip finds it by `data-strip`, not inside the panel.
- A tab dropped on the ribbon, past its tabs, goes to the left edge. With no header, only the top 4px of the window are the top edge.
- `--chrome` joins the styling API: the colour of the ribbon and of the row of tabs.
