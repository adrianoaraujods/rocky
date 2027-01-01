---
status: superseded by ADR-0030
---

# Links are Typst links with a `rocky:` scheme

> **Superseded** by [ADR-0030](0030-note-links-without-a-scheme.md): links drop the `rocky:` scheme. The target grammar and the findings on wikilinks in Typst still hold.

Links between vault files are real Typst links, `#link("rocky:<target>")[text]`, so they compile in plain Typst and survive PDF and HTML export. The target takes one of four forms:

- a bare note name (`rocky:Ideas`, which also matches aliases);
- the shortest unique path when the name alone is ambiguous (`rocky:Work/Ideas`);
- a vault-root path with a leading slash (`rocky:/Work/Ideas.typ`);
- a path relative to the linking note (`rocky:../Work/Ideas.typ`).

An optional `#heading` may follow. It matches a heading's Typst label first (`= Introduction <intro>` → `#intro`, stable when the heading is reworded), then its text (`#Introduction`). The picker inserts the label form when the heading has one. Which form new links get is a workspace setting, defaulting to the shortest, as in Obsidian. A target that matches more than one note is **ambiguous**: it is reported and shown with its candidates, never resolved silently. Embeds use Typst's own `#include` and `#image`, with no Rocky syntax.

`[[…]]` is never stored. It is only an opt-in typing shortcut that opens the same picker as **Ctrl+K** (the default shortcut of Insert link).

## Considered Options

Tested by compiling with Typst 0.15.1:

- **Wikilinks `[[Name]]` as stored syntax.** They compile in plain Typst (including inside content blocks and with intra-word underscores), but outside the app they show as literal bracketed text, not links. `[[Note#Heading]]` fails (`#` starts code: "unknown variable: Heading"), and `[[a@b]]` fails (`@` is a reference). `<`, `*`, `$` and `\` in a name would also break or restyle it.
- **A Rocky function, `#rocky.link("Name")`:** clean, but plain Typst fails with "unknown variable: rocky" unless every note imports a library.

## Consequences

- Note names may not contain `#`, because it separates the heading, nor the characters Windows forbids in filenames (`\ : * ? " < > |`), because vaults move between devices. Rocky refuses to create or rename a note with them (the old name stays and a warning explains why) and warns about existing files that have them. We considered percent-encoding (`rocky:C%23 tips`) instead; forbidding keeps link targets readable in raw source.

- In the app, a `show link` rule in the prelude turns `rocky:` links into note links (chips, missing and ambiguous states). The vault index reads them statically with `typst-syntax`.
- Renaming or moving a note offers to rewrite every link to it, with a preview.
- Typbase's equivalents (`#typbase.page-link` by generated id, `typbase://page/<id>`) don't carry over, because Rocky's note identity is the filename.
