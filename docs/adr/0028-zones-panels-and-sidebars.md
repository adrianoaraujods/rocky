---
status: accepted
---

# Zones, uniform panels and edge sidebars

> [ADR-0032](0032-ribbon-and-one-row-of-tabs.md) replaces the edge handles with toggles, moves the left sidebar's tabs to a ribbon, and puts the right sidebar's tabs along its top.
>
> [ADR-0046](0046-each-window-is-an-app-of-its-own.md) adds windows with only a main zone. Closing the last tab of one closes it, instead of showing a New tab.

The window is laid out in **zones**: one **main zone** in the middle and up to four **sidebars**, one on each edge (left, right, top, bottom). Each zone is tiled with **panels**, and every panel works the same way: any **tab** can go in any panel. A tab holds a file, a web page, a terminal or a **tool** (the file tree, search, backlinks, the outline). Settings and the Trash are dialogs, never tabs.

- **Sidebars appear and disappear with their tabs.** Dragging a tab to the edge of the window creates the sidebar on that edge; a sidebar with no tabs left disappears. Dragging a tab anywhere else only makes a new panel.
- **Each edge has one keybind** that collapses and expands its sidebar. A collapsed sidebar leaves a thin handle on its edge. The main zone never collapses or disappears; when its last tab closes, it shows one panel with a **New tab**, which offers what to open and gives its place to it. A panel is never empty, and a vault opens with a New tab when it has no other. The welcome note is only there while no vault is open.
- **Tab orientation follows the position.** Left and right sidebars stack tabs vertically on their side; top and bottom sidebars and the main zone have tabs along the top.
- **Each tool has one permanent instance** that cannot be closed and moves only between sidebars. Tools that allow it (search, the file tree) can also open extra instances anywhere, which close normally. Dragging a permanent instance into the main zone opens an extra instance instead. Because permanent instances always need a home, at least one sidebar always exists, without a special rule.
- **Each tool declares a default edge.** A tool's permanent instance goes to that edge the first time, on a new vault or when its plugin is turned on.
- **A file opens in a temporary tab**, whose title is in italics, and the next file opened in its panel while it shows takes its place, so reading through notes leaves one tab. An edit, a double click, "Keep open" in the tab's menu or a move to another panel keeps it for good. Ctrl+click and middle-click open a kept tab in the same panel. No click on a file or link makes a panel: dragging a tab does, and so do dragging a file or folder from the file tree and "Open to the right" in a file's menu. Opening a file that is open goes to its tab, or moves it there.
- **"Split right" and "Split down" open a tab's file a second time**, in a new panel beside or below it, and leave the tab where it is: the only way a file gets more than one tab in a window. All tabs of a text show the same text, with their own cursor, view mode and undo history; an edit in one reaches the others at once, and one of them saves for all. Of a drawing or spreadsheet, whose page has the document to itself, one tab takes edits at a time: the others wait until those are saved, and then open the file again. A third-party plugin's page cannot do that, so its tabs cannot be split.
- **A file or folder dragged from the file tree opens where a tab dragged there would go**, in a kept tab; a folder opens as a file tree of it. In the middle of a panel, content that takes links or pictures (a note being edited, a drawing) takes them instead. The edges that open a new panel are narrower there. Dropping on a panel never moves a file: only a file tree does.
- On a phone, each sidebar is a drawer from its edge and the main zone shows one panel at a time with a tab switcher.

The MVP builds only the main zone with tabs and splits and one fixed left sidebar holding every tool (one instance each), with its collapse keybind and handle. Dragging, other edges, extra instances, default edges and restoring the layout are in the post-MVP spec, on the same model.

## Considered Options

- **Separate kinds of panel (content panels, tool panels, sidebar panels):** a tool could not be stacked with content or placed in a normal panel, and every new kind of tab would need a rule for which panels accept it.
- **Sidebar panels that tile anywhere and can be pinned to an edge, limited to four with numbered keybinds:** the limit and the slot numbering were arbitrary, and unpinned sidebar panels needed their own collapse rule.
- **Tools that can be closed and reopen in a fixed "first sidebar":** needs an order of sidebars and a way to find closed tools again. Permanent instances remove both problems.
- **Settings and Trash as tabs:** they are app screens, not content; dialogs keep tabs for things the user works on.

## Consequences

- The layout code models zones, panels and tabs from the start, even though the MVP shows a fixed layout, so the post-MVP work adds to it instead of replacing it.
- The existing Trash view and any settings screen become dialogs.
- Persisting the layout needs a file in `.rocky/` separate from `settings.json`, so layout changes don't churn the user's configuration. It is post-MVP.
