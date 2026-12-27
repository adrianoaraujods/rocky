---
status: accepted
---

# Drawings are notes, kept in `.excalidraw` files with their properties inside

Rocky makes and edits drawings in one format, `.excalidraw`. The user wants drawings to have properties and links like any note, and does not want two formats for one thing.

## Decision

- **`.excalidraw` is a note document type** (ADR-0027). A drawing has a note name in the shared name space, tags, aliases, parents and backlinks, and its links follow a rename.
- **Its properties are a `properties` entry at the top of the file's JSON**, with the same keys and meaning as ADR-0020. The Properties item of Excalidraw's own menu opens them.
- **Where a Markdown note embeds one, by its name or its file name, it is a picture**, drawn as those of ADR-0036. Its properties are no part of the picture.
- **One link for each element**, kept in Excalidraw's own `link` field. A text element is linked as a whole: Excalidraw can't style part of a text, and its field opens in other apps too. The text in a shape has the shape's link, as Excalidraw selects the two as one. Rocky writes a wikilink, and a path as in a Markdown link where a wikilink can't have the name.
- **Links are kept as they are written.** Excalidraw cleans every link it loads as if it were a web address, which turned `[[data#Sources: two]]` into `about:blank`. The page puts its own function in place of that one (`sanitize-url.ts`): only links to scripts are blocked, and the app checks a link again before opening it.
- **A formula is a picture that carries its source**, so other apps show it and Rocky can edit it. The source is LaTeX, as in Markdown notes, and its language is recorded with it: the user wants Typst in drawings and Markdown notes later, in a spec of its own. Both are in the element's `customData`, under `rocky.formula` (`packages/excalidraw-frame/src/formula.ts`), which is where whatever else Rocky keeps with an element goes.
- **The picture is an SVG of shapes alone.** KaTeX sets the formula on the app's page, and its letters and lines are copied as outlines (`formula-picture.ts`). An image loads no font, and each browser draws MathML with its own fonts and rules: Chromium left brackets small and boxes out. Letters KaTeX has no font for, such as Cyrillic, stay text.
- **The app has the box a formula is written in**, not the plugin's page: the app has KaTeX already, for Markdown notes, and a converted drawing's formulas are made there too. The page asks for the box and is sent the picture.
- **Obsidian's Markdown drawings stay view-only** (ADR-0036). A command converts one to `.excalidraw`: properties carried over, formulas still editable, links to it updated, the original in the trash. Rocky never writes that format.
- **Rocky keeps its own code on the official Excalidraw package.** Pieces of Obsidian's Excalidraw plugin may be reused with credit, as its licence file is AGPL like Rocky's.

## Considered Options

- **Obsidian's `.md` format:** properties come free, but the note repeats each text, link and image of the drawing for Obsidian's index, which every save would have to keep right, and it is pages of base64 as a Markdown note.
- **Properties in a file beside the drawing:** safe from other apps, but the two get separated when moved or copied outside Rocky.
- **Port the Obsidian plugin:** its view alone is about 8,300 lines tied to Obsidian's API.

## Consequences

- Excalidraw's format has no place for `properties`, so an app that saves the file is expected to drop it. The drawing is kept. The user accepted this.
- Rocky must put `properties` back on every save: Excalidraw's own serializer leaves it out. The app does it, not the plugin's page: page saves and property edits go through one queue for the file (`frame-file.ts`), so neither overwrites the other.
- A drawing is a note only while the plugin is on, and is never the default note type.
- `Plan.excalidraw` and `Plan.md` now have the same note name, so existing vaults may get new ambiguity warnings.
