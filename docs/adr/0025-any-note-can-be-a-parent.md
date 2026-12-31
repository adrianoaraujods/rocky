---
status: accepted
---

# Any note can be a parent

As in Trilium, **any note can have children** in the tree, not only folders and folder notes. It does so by becoming a folder note: when the user creates a child under a plain note `X.typ`, or has it show a clone ([ADR-0043](0043-folder-settings-in-the-folder.md)), Rocky first moves the file to `X/X.typ`, and the child is created, or the clone kept, inside `X/`. Links survive because note links resolve by name, and the name doesn't change.

## Considered Options

- **Only folders and folder notes can be parents:** simpler and maps one-to-one onto the disk, but it isn't the Trilium structure Rocky promises, and users would have to create folders by hand before nesting anything.

## Consequences

- Creating a child can move its parent's file. That's a real filesystem move, so external tools see it, and path-form links to `X.typ` (`rocky:/…/X.typ`) are rewritten like any other move. So are the moved note's own relative links. Rocky does this without asking, since the user asked for a child and not for a move; links that cannot be updated are reported, and the child is made all the same.
