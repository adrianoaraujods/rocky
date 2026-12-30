---
status: accepted
---

# Markdown notes are Obsidian-compatible, through remark-obsidian-md

Markdown notes (`.md`) are the second note document type (ADR-0027), shipped as a built-in plugin (ADR-0029). They are written so an Obsidian vault opens in Rocky, and a Rocky vault opens in Obsidian, with links working both ways.

## Syntax

CommonMark plus GitHub's additions (tables, task lists, strikethrough, autolinks), `$…$` maths, and the Obsidian syntax that `remark-obsidian-md` parses: wikilinks, `![[…]]` embeds, callouts, highlights, `%%comments%%` and `^block` ids.

`$$…$$` is display maths wherever the two are, as in Obsidian: alone on their lines, beside the formula, or in the middle of a line. A `$$` that nothing closes is text, so it never takes the rest of the note. Blank lines are allowed only in a formula whose opening `$$` is alone on its line, and only before lines that could be maths: the opening `$$` of a formula being typed would otherwise pair with the next one's. A formula also starts right after a block of HTML, which in CommonMark would go on until a blank line.

`$…$` is maths by the rule of Pandoc and Obsidian, so that `$5 and $6` is text: the opening `$` has no space after it, and the closing one no space before it and no digit after it. The vault core finds links by the same rules, for `$$` too, so a link between two prices, or after a `$$` left open, counts for backlinks and renames; the preview and the core are tested with the same cases (`maths-links.json`).

## Properties

YAML frontmatter between `---` lines, starting on the very first line, with ADR-0020's schema and reserved keys (`title`, `aliases`, `icon`, `parents`, `cssclasses`, `tags`). The panel's edits keep the rest of the YAML as ADR-0020 says. Tags come only from `tags:`. Inline `#tags` in the body are text.

Live preview shows frontmatter only in the properties panel: its text is hidden, and the caret, selections and edits stay out of it. Source mode shows the text and no panel, but still says why it could not be read. Frontmatter whose YAML does not parse stays visible in live preview, to be fixed there, and is hidden once it can be read and the caret has left it. A reserved key of the wrong kind (`title: 2024`) is shown read-only in the panel with the problem, and is fixed in source mode.

A note may also start with a rule, a `# heading` and another rule, which is the same text as frontmatter with only a comment. Hiding a heading is worse than showing a comment, so **lines between the two `---` that hold nothing but comments, one of which Markdown reads as a heading (`# ` to `###### ` and some text), are the note's body**: shown and edited as headings, in the outline, with their links counted, and with new properties written above them. The vault core and live preview share the rule and its cases (`frontmatter.json`). Obsidian takes such text for frontmatter.

When the last property beside such comments is removed, Rocky writes `{}`, YAML for no properties, under them. So they stay frontmatter, hidden, also when the note is opened again or by another tool, and the panel is empty, ready for a property. The `{}` goes when a property is added. Comments that can't be headings (`#draft`) need no `{}`.

## Links

- **Markdown links** use ADR-0030's grammar: `[text](Ideas.md)`. A name with spaces is written with `%20`, as Obsidian does (`[text](My%20Note.md)`), and `<My Note.md>` is read too. Rocky writes the linked note's own extension (`.md` or `.typ`) and reads links without one.
- **Wikilinks** `[[Ideas]]`, `[[Ideas#Heading]]`, `[[Ideas|text]]` and `[[Ideas#^block]]` are stored links in Markdown notes. As in Obsidian, they leave out `.md` and keep any other extension (`[[Paper.typ]]`). The body of a Typst note still can't store them (ADR-0021's findings), so there they stay a typing shortcut; its properties can ([ADR-0037](0037-wikilinks-in-typst-note-properties.md)).
- **Wikilinks in properties**, in any quoted or multi-line value (`up: "[[Ideas]]"`), are links too, as in Obsidian: they count as backlinks and follow a rename. The unquoted `up: [[Ideas]]` is a YAML list in a list, not a link.
- Which syntax the link picker writes in a Markdown note is a workspace setting, defaulting to wikilinks, as in Obsidian.
- Both syntaxes resolve through Rocky's resolver, plugged into `remark-obsidian-md`'s pluggable resolver. A note's own name wins over another note's alias. A name that several notes have is ambiguous, not Obsidian's nearest-the-root pick.
- `#heading` matches a Pandoc-style `{#id}` first, then the heading's text, then the text as Obsidian compares it (without case and punctuation, and with the markup as it is written), then its GitHub slug.
- `![[…]]` embeds images, other files and other Markdown notes. Embedding a Typst note in a Markdown note, or the reverse, is later work.
- **An embedded spreadsheet is a table in the note's own page**, neither a picture nor a frame. The spreadsheet plugin's page reads the file out of sight, one page for all embeds, and answers with the cells' text and formatting; it has no way to write. The app puts text in as text and takes only colours and sizes it has checked, so a file can put no HTML or CSS in the page. What a link has after `#` is a sheet range, which `sheet-range.ts` of the spreadsheet plugin alone reads and writes. At most 5,000 rows, 100 columns and 100,000 cells show, and its bar says when there are more. Only the rows near those in view are in the page: the browser goes over every cell there for each key typed in the note.
- **"Copy embed" copies text that works wherever it is pasted.** A sheet whose name a wikilink cannot have, such as one with `|`, gets a Markdown embed (`![](Costs.xlsx#'A%7CB'!A1)`), whatever the setting. When the setting asks for paths relative to the note, which is not known yet, the text has the path from the vault's root, and Rocky makes it relative as it is pasted in a Markdown note. Whole rows and columns become the range that has data when they are copied. Hidden rows and columns inside a selection do not show in the embed either.
- **In HTML**, wikilinks, Markdown links and the paths in `href` and `src` are links too (ADR-0035).

## Editing and preview

The editor is `codemirror-obsidian-md`, parsing with remark (`remark-parse`, `remark-gfm`, `remark-math`, `remark-obsidian-md`). Its live preview is Obsidian's inline style, built from CodeMirror decorations; it doesn't use the frame model of Typst notes. Rocky depends on the published npm packages, pinned exactly. When Rocky needs something they lack, an issue is opened in the obsidian-md repository and the change lands there first.

The editor's document breaks lines at `\n` only, and Rocky remembers each line ending of the file (`packages/editor/src/line-endings.ts`, used for every text file, Typst notes too). Saving writes them back: an untouched line keeps its own, also in a file that mixes them, and a new line gets what most of the file uses. A place in the file (a heading the vault core found) and one in the document differ when lines end with `\r\n`; `toDocPosition` and `toFileOffset` convert them.

## Defaults

The Markdown note plugin is off by default, and the "developing with agents" profile turns it on. Markdown has no imports, so Markdown notes never have dependencies and are never one.

## Considered Options

- **`[text](rocky:Ideas)`:** what spec #76 first proposed. No other Markdown tool understands it (ADR-0030).
- **Wikilinks only as a typing shortcut, as in Typst notes:** consistent with Typst notes, but an Obsidian vault's links would not resolve.
- **Render Markdown through Typst (`cmarker`):** one rendering engine, but slower, and GitHub's additions and Obsidian's syntax would have to be ported. Kept for cross-format embeds.
- **Remember which note's comments were left by the panel** instead of writing `{}`: it would hold only on one device, and a heading typed later in their place would be hidden.
- **A new Markdown editor:** `codemirror-obsidian-md` already exists, uses the same CodeMirror 6 stack and is maintained by the same author.

## Consequences

- Rocky's link extraction and rename rewriting handle three syntaxes: Typst `#link`, Markdown links and wikilinks.
- A change to Markdown syntax is first a release of `remark-obsidian-md`.
- Obsidian syntax that `remark-obsidian-md` excludes (inline tags, Dataview, canvas) stays text.
