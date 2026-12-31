---
status: accepted
---

> [ADR-0037](0037-wikilinks-in-typst-note-properties.md) lets property values hold wikilinks, for now.

# Properties are YAML inside a leading Typst comment

A note's properties are a YAML header at the very top of the `.typ` file, wrapped in a Typst block comment:

```typst
/*---
title: C# tips
tags: [work]
cssclasses: [wide]
---*/
```

The file stays valid Typst for any tool (the plain Typst CLI, Tinymist, VS Code), and inside Rocky the editor shows the header as a properties panel, so users never see the delimiters. Reserved properties are `title`, `aliases`, `icon`, `parents`, `cssclasses` and `tags`. Every other key is a free-form attribute. Invalid YAML is reported as a diagnostic and the note still renders.

Live preview and read mode hide the header's text, and in live preview the caret, selections and edits stay out of it. Source mode and side by side show it as text, without the panel, and report there what is wrong with it.

Editing a property writes only that entry. Every other entry keeps its text, place, quoting and layout, and a new property goes last. A list is changed item by item. Comments are never lost, even those inside what is removed: they stay on lines of their own. A date (`2026-12-24`, `2026-12-24T14:30`) keeps its quotes when another date takes its place, and is written without quotes where it had none. Moving a property moves its text as it is, with the comments right above it and those indented below it; comments and blank lines that stand alone stay where they are. An edit or a move that YAML features such as anchors make impossible without losing text or changing a value is refused, to be made in source mode. A move is never a reason to write the YAML anew. Only YAML with no comments, anchors or tags is ever written anew.

## Considered Options

Tested by compiling files with Typst 0.15.1:

- **Bare `---` YAML (frontmatter), stripped by Rocky before compiling.** In the app this works without shifting positions (`---` → `/*-`). But outside the app, `---` is Typst's em-dash shorthand, so a header like `title: My note` prints as text (`— title: My note —`), and common values fail to compile:

  | Header line | Plain Typst result |
  |---|---|
  | `title: "C# tips"` | error: expected expression |
  | `email: me@x.com` | error: label `<x.com>` does not exist |
  | `price: $5` | error: unclosed delimiter |

  That breaks "files stay usable without Rocky" (archived ADR-0001) for any vault containing `#`, `@`, `$`, `<` or `\` in a property.
- **`#metadata((…)) <props>`:** real Typst and readable with `query`, but it's a nested dictionary rather than YAML, and anything beyond literal values needs a compile before we can read it.
- **`#set document(…)`:** real Typst, but limited to fixed fields.

## Consequences

- Outside the app, Typst code can't read properties. Inside the app, the prelude passes them in.
- A `*/` inside a YAML value would end the comment early. This is rare, and the parser should report it.
- Included notes (`#include`) stay valid, because their header is a comment.
- Tags are plain strings; tags as notes may come later.
- A UTF-8 byte order mark may come before the header, or start any other text file. Rocky reads and shows the text without it, so the header is still at the very top, and saving keeps the mark the file has. It never adds one.
