---
status: accepted
---

# A Markdown table is always a table, and each cell is written in its own small editor

`codemirror-obsidian-md` 0.3.0 leaves tables as source: its parser drops them, as it drops maths. Everything else in a Markdown note's live preview (ADR-0031) shows its source while the cursor is in it. A table does not follow that rule.

## Decision

- **A table never turns back into source in live preview.** It is one CodeMirror widget over its lines. A table whose source is being typed stays source until the cursor leaves it. Source mode shows the source of any table.
- **The cell being written holds a small CodeMirror editor** with the note's own live preview, so emphasis, links and the link picker work in it as they do in the text. It has no text or history of its own: every edit is at once an edit of the note's document, in the note's undo history. The note's cursor follows the cell's.
- **A cell's editor shows the text, not its source:** a pipe is `|`, and is written as `\|`. A line break is `<br>`.
- **The cell's menu has the writing menu's items after its own.** Formats and links go in the cell. Blocks, such as a callout, go below the table.
- **An edit changes only what it must.** Cells aren't padded to line up, and rows without outer pipes or with cells missing are left so. A row gets outer pipes when it would otherwise stop being that row. Opening a note writes nothing.
- **What GitHub drops is still shown.** A row with more cells than the header gets extra columns, since an editor must not hide the user's text.
- `markdown-table-model.ts` reads a table's lines and returns the changes for an edit. `markdown-table.ts` draws the table and keeps the cursor out of its source.

## Considered Options

- **Show the source under the cursor, like other blocks:** consistent, but the source of a wide table is unreadable, and moving between cells is what tables are for.
- **`contenteditable` cells:** lighter, but input methods, Android keyboards, pasting, link picking and inline preview would be written again.
- **Wait for a `codemirror-obsidian-md` release with tables:** ADR-0031's rule. Rocky's tables depend on its own link widgets, menus and undo, so they start here, as its maths did; the parser's omission can still be fixed there.

## Consequences

- The whole table is drawn at once, not by the lines in view. Edits redraw only the rows they change, which keeps a table of 200 rows within a frame or two per key.
- The library's parse drops tables, so Rocky parses the note itself (ADR-0035).
