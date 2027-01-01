---
status: accepted
---

# Rocky draws the Markdown its library leaves as source: code, quotes, callouts, rules, footnotes

`codemirror-obsidian-md` 0.3.0 leaves code blocks and rules as source, shows a callout's title without its markup, and can't fold a callout or draw one inside another. Obsidian does all of these, and ADR-0031 wants its look.

## Decision

- **Rocky parses the note itself, once** (`markdown-parse.ts`), with the library's own pipeline. The library drops tables, code, maths and footnotes from its parse, so a note with any of them was parsed twice.
- **A block of several lines is one element around its lines** (`markdown-boxes.ts`, CodeMirror's block wrappers): a callout, a quote, a code block. Boxes nest, and a line added inside a box is in it before the next parse. The styles on each line that the library uses can do neither.
- **The source shows by the line, not by the block, where the block is long:** a callout or quote shows its `>` and `[!type]` only on the lines the cursor is on. A code block shows both its fences with the cursor anywhere in it. The fences keep their two lines when hidden, so nothing moves.
- **Enter on an empty line of a quote or callout leaves it**, one level at a time, as an empty item leaves its list. It puts a blank line in between: text right under a quote's own is still part of the quote.
- **Folding a callout never changes the file.** `-` starts folded and `+` starts open, and what is folded by hand is kept while the note's preview is open. A cursor that gets into a folded body, from a search for one, opens it. One key never deletes text that is folded away.
- **A footnote is its number**, by where each is first named, and pressing it shows what it says, links and all. Rocky has no reading view with footnotes at its end; only a printed note has them there (ADR-0045).
- **Highlights may go over several lines** (`markdown-highlights.ts`), as in Obsidian. This is an addition to the parser until `remark-obsidian-md` has it.
- **An embed shows only what it names.** `![[Note#heading]]` and `![[Note#^block]]` that name nothing say so, instead of showing the whole note. A picture from the web is a link, since opening a note should not fetch anything.
- **Of HTML, only inline tags that format text are drawn** (`markdown-html.ts`): `b`, `strong`, `i`, `em`, `u`, `s`, `del`, `mark`, `small`, `sub`, `sup`, `kbd`, and `<br>`. The tag is looked up in that list and made by Rocky, and its attributes are dropped: no HTML of a note reaches the page. Any other HTML stays visible as its source.
- **Links in HTML are links**, in blocks, in attributes and in `<!-- comments -->` too: they count for backlinks, follow a rename, and live preview draws them in the HTML's source. In CommonMark and Obsidian the inside of an HTML block is not Markdown, so there `[[Ideas]]` is only text. But someone who writes it means the note, and a link that a rename passes over is broken without a word, while one rewritten in a comment does no harm. Code, maths and `%%comments%%` in HTML hold no links, as elsewhere. `<script>` and `<style>` are no exception: they are rare, and where they end is easy to get wrong, which would lose real links after them. An embed there is drawn as a link, so that nothing commented out is shown. In a table's cell they are drawn too. The vault core and live preview are tested with the same cases (`html-links.json`).
- **The `href` and `src` of a tag are links when they are the path of a file from the note**, such as `<img src="pictures/a.png">`. They are paths as in any web page: `Ideas.md` is the file beside the note, never one with that name elsewhere, and a rename writes a path again, whatever the workspace's link style, in the same quotes and with the same characters escaped. An address on the web, `data:`, one from a site's root (`/a.png`), a part of the page (`#a`), one with a `?` and a name without an extension are none, and are never changed. Live preview draws the address itself as the link, in the HTML's source, and never the picture.
- **The vault core reads a note block by block** (`markdown_blocks.rs`), as CommonMark and the preview do, and looks for links in one block at a time. A code span, a formula or a fence left open ends with its paragraph, cell, quote, list item or HTML, instead of hiding the links in the rest of the note. The two are tested with the same cases (`block-links.json`). Where they can't agree, the core counts a link too many: `[[Ideas|text]]` in a table without `\|` is drawn in two halves, but still follows a rename.
- **A `%%comment%%` ends where it closes**, also at the start of a line, and what is after it is shown. One left open hides the rest of its line. One that starts a block can go over several lines, and over blocks of any kind; left open, it hides the rest of the note (`markdown-comments.ts`, `readBlocks`).
- **A numbered task has a checkbox after its number**, `1. [ ]` as well as `- [ ]`.
- **Code is highlighted by the languages the code editor already has**, each loaded when a note first needs it.

- **A Mermaid block is its diagram**, drawn by Mermaid at its strict level in a sandboxed frame without network (ADR-0029, `markdown-diagrams.ts`) and shown as an image. A note can come from anywhere, and a diagram may name pictures on the web. Until it is drawn, and when it can't be, the block is its code.

## Considered Options

- **Wait for the library:** ADR-0031's rule. These blocks depend on Rocky's styles, menus and languages, as tables (ADR-0034) do.
- **Draw all of a note's HTML through a sanitiser**, as Obsidian does: a note can come from anywhere, and what a sanitiser lets through (styles, pictures, forms) can still imitate the app or fetch from the web.
- **Read an address in HTML as a Markdown link**, by name and in the workspace's link style: one rule for all, but `<a href="index.html">` would point at any `index.html` in the vault, and a rename would write addresses that work nowhere but in Rocky.
- **A Markdown parser made by others in the vault core**, such as `pulldown-cmark`: it has no `%%comments%%`, and reads maths by other rules than the preview.
- **Leave links in HTML blocks out of backlinks and renames**, as CommonMark reads them: core and preview would agree too, but renaming a note would silently break them.
- **Write the fold back to the file as `+` or `-`:** it would survive closing the note, but reading a note would change it.
- **Mermaid in the app's page, in parts:** a flowchart would load less than the whole 3.6 MB, but a note's text would run through it beside the vault.

## Consequences

- Mermaid adds 3.6 MB to the app, loaded when a note first has a diagram.
- A CSS snippet can style `.callout[data-callout="…"]`, `.callout-title`, `.rocky-quote` and `.rocky-code` as whole boxes.
- Code inside a block is not kept on one line: long lines wrap, which suits a phone.
