---
status: accepted
---

# A folder's settings, order and clones are in a file inside it

What the user chooses for a folder (display title, icon, folder note, templates, and the order of its items with separators, links and clones) is in `.rocky.json` inside that folder. It goes along when the folder is moved, copied or synced, and works without a central list to keep right. The idea is Fumadocs' `meta.json`.

**Clones are entries there too, and the `parents` property, in which a note named the places it was cloned to, is gone.** An order needs to say where a clone is among its siblings, so the folder's file has to name it anyway; with `parents` as well, the two would have to be kept the same through every rename. It also lets files without properties, and folders, be cloned.

## Considered Options

- **`meta.json`, as Fumadocs has it:** a vault can hold code projects that already have one, and Rocky would write in it. Publishing with Fumadocs is no longer planned (ADR-0022).
- **One file in `.rocky/` for the vault:** loses a folder's settings when it is moved outside Rocky, and every change on two devices conflicts.
- **Keeping `parents`, alone or kept the same as the folder's file:** alone, it has no place in the order and works only for notes; both is two truths.
- **Ordering by dragging in the tree:** dragging there moves files. A small slip would do the other thing.

## Consequences

- Items that the file does not list are shown after those it does, so that a new file is never hidden. Fumadocs hides them.
- The order is written whole when it is saved. If the file or the folder changed while the dialog was open, the two are merged, so that neither side's change is lost. An item Rocky does not understand is kept as it is written.
- A note no longer says where its clones are. A clone is only an entry, with the path of the real file. When that file is moved or renamed outside Rocky, the entry leads nowhere until the user points it to the file again.
- A move that would put a folder inside itself, through clones at any depth, is refused, as is a clone that would. In files written by hand, the tree stops where a folder repeats, 32 clones deep, or at 20,000 rows of clones under one folder.
- A clone whose file is moved into the folder that shows it becomes that file's own entry, in the same place. Sorting a folder by name again keeps its clones, which only its file knows.
- Deleting a file or folder removes its clones, and restoring it does not bring them back.
- A plain note has no folder to hold clones, so giving it one turns it into a folder note first, as its first real child does (ADR-0025).
- The folder note can be any note in the folder; the one with the folder's name stays the default (ADR-0022).
- `parents` is an attribute as any other. Rocky neither reads old ones as clones nor converts them.
