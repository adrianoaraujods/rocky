---
status: accepted
---

> [ADR-0043](0043-folder-settings-in-the-folder.md) lets a folder name another note in it as its folder note.

# A folder note lives inside its folder

A folder's own note shares the folder's name and lives **inside** it: `Projects/Projects.typ`. In the tree, the folder's name is underlined and opens this note; the rest of its row opens and closes the folder. Renaming the folder renames its folder note, and the other way round. Earlier Rocky designs put the note **beside** the folder (`Projects.typ` next to `Projects/`) only so Fumadocs could use it as a section page. Fumadocs is no longer planned, so that reason is gone.

## Considered Options

- **Beside the folder:** every move or rename is two filesystem operations, and sync tools or other file managers can split the pair.
- **`Projects/index.typ` or `Projects/main.typ`:** these give many notes the same name, which collides with filename identity and makes `rocky:` links ambiguous.

## Consequences

Moving, zipping or copying a folder carries its note along, and relative paths inside the note (`#include "./diagram.typ"`) point at the folder's own files. It's also the default in Obsidian's folder-notes plugin.
