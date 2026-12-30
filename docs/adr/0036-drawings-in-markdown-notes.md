---
status: accepted
---

> [ADR-0038](0038-drawings-are-notes-in-excalidraw-files.md) adds converting such a note to an `.excalidraw` file, which this ADR had ruled out, and makes `.excalidraw` files notes.

# Drawings that Obsidian keeps in Markdown notes are shown, not edited

Obsidian's Excalidraw plugin saves a drawing as a Markdown note: `excalidraw-plugin` in its frontmatter, the elements' text and links, and the drawing itself, compressed, in a code block. As a Markdown note it is pages of base64. Rocky's drawing plugin opens `.excalidraw` files, which hold the same scene.

## Decision

- **While the Excalidraw plugin is on, live preview shows such a note as its drawing**, in the plugin's frame (ADR-0029) and Excalidraw's view mode. Source shows the note's text. With the plugin off it is a note like any other.
- **Where another note embeds one, it is a picture.** One hidden frame with the plugin's page draws them all as SVG, and goes away when nothing asks. The SVG is shown as an image, which runs nothing. Embeds of `.excalidraw` files go the same way.
- **Rocky never writes these notes.** The frame gets the scene and no way to save. Converting one makes another file, and moves the note to the trash as it is. The note also lists each text, link and image of the drawing for Obsidian's index, and a save that did not keep these the same would lose work.
- **An element's link opens as one in a note does** (`drawing-link.ts`): `[[Ideas]]` and paths in the vault, web addresses where the note's would, and any other scheme is refused. The frame can open nothing itself: it announces the link that was pressed, and the app checks it. Links in `.excalidraw` files open the same way.
- **Images come from the vault, and formulas are drawn as those of an `.excalidraw` file** ([ADR-0038](0038-drawings-are-notes-in-excalidraw-files.md)). A picture from the web is left empty.

## Considered Options

- **Editing:** needs what Obsidian's plugin does on save, kept in step with its versions. Turning a note into an `.excalidraw` file was ruled out here, as it would break the links to it. [ADR-0038](0038-drawings-are-notes-in-excalidraw-files.md) has it, with the links updated.
- **A frame for each embed:** each would load megabytes of script.
