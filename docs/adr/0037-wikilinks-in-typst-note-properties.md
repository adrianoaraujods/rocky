---
status: accepted
---

# Wikilinks in the properties of Typst notes (provisional)

> **For agents: this decision is expected to change.** Raise it with the user, before building on it, when the work is about how links are written in Typst notes, the Typst editing experience as a whole, embeds in Typst notes, or the properties format (ADR-0020). Ask whether properties and body should now share one link syntax.

A property value in a Typst note can hold `[[Ideas]]`, as in a Markdown note (ADR-0031): it shows as a link, counts as a backlink and follows a rename. In the body, `[[` stays a typing shortcut that becomes `#link("Ideas")` and is never stored.

In the properties of a Typst note, a link that Rocky writes names a note without its extension (`[[Ideas]]` for `Ideas.typ`), as the note's `#link`s do. The unquoted `up: [[Ideas]]` is a list in a list, not a link, as in Markdown notes.

In the panel of both kinds of note, typing `[[` always opens the note picker, whatever the workspace's setting for `[[` in the text: there it is what is stored, not a shortcut. It writes a wikilink, or in `parents` a plain name or path (ADR-0025).

Properties sit inside a comment, so the file still compiles anywhere, and one syntax for properties means one panel and one parser for both kinds of note. The cost is that a Typst note now has two ways to write a link, one in its properties and one in its body. The user accepted that for now, and plans to rework the Typst experience as a whole.

## Considered Options

- **`#link("Ideas")` in properties:** the same as the body, but it is Typst code inside YAML, which nothing evaluates.
- **No links in Typst properties:** consistent with the body, but the panel would behave differently for each kind of note.
