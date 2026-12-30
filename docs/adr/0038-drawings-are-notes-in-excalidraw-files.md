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
- **A picture from the vault is a copy that knows its file.** An image dropped from the file tree, or inserted with the canvas menu, is kept in the drawing, so that other apps show it. Its path from the vault's root is in `rocky.file` of the element's `customData` (`picture-file.ts` in the plugin's page). The vault core counts that as a link: a backlink that follows a rename or move. Any other file dropped becomes a text with its name, linked to it; a folder stands for its folder note, or for the files directly in it.
- **A picture that changed in the vault is shown, not saved.** The drawing and its embeds show the image as it is now. That is no edit and no step to undo: the drawing's file gets the new copy with the user's next edit. So looking at a drawing never writes it, which on a synced vault would make conflicts of nothing. The price is that another app shows the old copy until then, and so does Rocky if the image is deleted first. Undoing something from before the change does not bring the old picture back. While the user is drawing, dragging, cropping or typing, the new picture waits.
- **A new picture keeps the place, size and crop of the old one** when its proportions are the same. With others it would be stretched, so it is whole, around the same middle, and covers as much of the drawing as the old one did: an image that changes back has its old size again.
- **The app reads the images, not the plugin's page.** It sends the page what the user dropped or chose, and the images that the drawing's file names, only when the vault's index has them and they are images: what a drawing's file says may be anyone's words. A drop takes 20 MB of images, and a drawing 48 MB of copies, as each save writes them all and Rocky's server takes 64 MB at a time. An SVG's scripts never run, as it is only drawn as an image.
- **Obsidian's Markdown drawings stay view-only** ([ADR-0036](0036-drawings-in-markdown-notes.md)). Rocky never writes that format. "Convert to .excalidraw", on the drawing as it is shown, makes a file of it: `Plan.md` and `Plan.excalidraw.md` both become `Plan.excalidraw`, beside them.
- **What a converted drawing holds** (`drawing-conversion.ts`): the same elements, with formulas and vault pictures in the form described above, the properties but for those that start with `excalidraw-`, and the links as the note's text has them, which Obsidian keeps right when a file is renamed and the drawing's JSON does not. An image that Rocky cannot show keeps what it was of as its link.
- **The user is told first of all that changes or goes:** the links that will be updated, those to a part of the drawing (they open the whole of it), the images that are left out, and the text that is only in the note, such as what is on its back. A drawing, property or image that cannot be read stops the conversion, and so do edits that cannot be saved.
- **The original goes last.** The vault core does all the steps in one call (`convert.rs`): it writes the new file and reads it back, updates the links, checks that the original is still what was converted, and only then moves it to the trash. When a step fails, it puts the links back and removes the new file. A file that another program changed meanwhile is left alone, the new one included. If it is one with links, the new drawing stays too, as they may lead to it. The user is told.
- **An Obsidian drawing and the `.excalidraw` file it converts to are one drawing to a link**, while both are there: the `.excalidraw` file, unless it cannot be read or is empty. So the app can be closed at any step and every link still works, converting again goes on from there, and an original restored from the trash makes no link ambiguous.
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
