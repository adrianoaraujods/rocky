---
status: accepted
---

> [ADR-0043](0043-folder-settings-in-the-folder.md) moves clones to the folder's settings and removes the `parents` property.

# Any note can be a parent

As in Trilium, **any note can have children** in the tree, not only folders and folder notes. A note can list a plain note in its `parents` property, and it then appears under that note in the tree overlay as a clone. When the user creates a **real** child (a new file) under a plain note `X.typ`, Rocky first converts `X.typ` into a folder note: the file moves to `X/X.typ` and the child is created inside `X/`. Links survive because note links resolve by name, and the name doesn't change.

## Considered Options

- **Only folders and folder notes can be parents:** simpler and maps one-to-one onto the disk, but it isn't the Trilium structure Rocky promises, and users would have to create folders by hand before nesting anything.

## Consequences

- Creating a child can move its parent's file. That's a real filesystem move, so external tools see it, and path-form links to `X.typ` (`rocky:/…/X.typ`) are rewritten like any other move. So are the moved note's own relative links. Rocky does this without asking, since the user asked for a child and not for a move; links that cannot be updated are reported, and the child is made all the same.
- An entry in `parents` follows a rename or move of the note or folder it names, in every note type, as links do: only the entry's own text changes, and one that cannot be updated is reported with the links. It is a place in the tree, not a link, so it is no backlink.
- A folder and its folder note (ADR-0022) are one place in the tree, so `X`, `/X` and `/X/X.typ` in `parents` all name it. The folder note stands for it: what is under it shows under the folder and under every clone of the note. The path a note had before it became a folder note (`/X.typ`) keeps naming it, so giving a note its first real child changes no other note's `parents`. Its own `parents` that are relative paths are rewritten, as it moves one folder down; when one can't be, the child is refused and nothing moves.
- Clone children under a plain note need no conversion, because they exist only in the tree overlay.
- Clones are listed under each other at most 32 deep, and at most 20,000 in one folder: a few notes that name each other as parents would otherwise be millions of rows. A note whose clones are left out says so in its row; its links and its file are not touched.
