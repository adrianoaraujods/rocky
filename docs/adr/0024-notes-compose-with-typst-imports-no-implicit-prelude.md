---
status: accepted
---

# Notes compose with Typst imports, and there is no implicit vault prelude

Notes share code the way any Typst project does: `#import "/templates/base.typ": *` for definitions and `#include` to render another note in place, with the vault as the Typst project root. **Every `.typ` file is a note**, including templates and libraries that are mostly `#let`, so the identity rule stays one rule and templates stay linkable and searchable. The vault index tracks what a note imports, includes or reads (`image`, `csv`, `bibliography`…) as **dependencies**: a dependency that changes, appears or goes re-renders the notes that use it, and a note shows which notes use it. Typst itself reports cyclic imports.

Rocky has **no user-defined prelude** that is silently prepended to every note. Shared styles and helpers are imported explicitly; new-note templates can insert the import line. Rocky's own prelude only carries app concerns: theme colours, page width and the `rocky:` link rule.

## Considered Options

- **A vault prelude** (e.g. `.rocky/prelude.typ` prepended to every note): convenient, but every note then compiles only inside Rocky, and plain Typst fails on the definitions it can't see. That quietly breaks archived ADR-0001's "files stay usable without Rocky", note by note.
- **Only some `.typ` files are notes** (a templates folder or a marker property): avoids empty-looking library notes, but adds a second identity rule to explain and maintain.
- **Ignore imports** (let Typst resolve them but not track them): imported changes would leave stale frames in the notes that use them.

## Consequences

- **Paths follow a rename or move**, of the note or of the file, with the same preview as links ("Update links?"): the string in `#import`, `#include`, `image`, `read`, `csv`, `json`, `yaml`, `toml`, `xml`, `cbor`, `bibliography`, `plugin`, `path` and `pdf.attach`, an image's `icc`, the `style` of `bibliography` and `cite`, and the `theme` and `syntaxes` of `raw`. A path stays relative or from the vault root, as it was written, because Typst reads it and the link-target setting does not apply. Packages (`@preview/…`), computed paths, comments, raw text and a note's own function with one of those names are left alone, and so is a path to a file that does not exist (one in an ignored folder counts as there: the index can't tell).
- **A module keeps its name.** `#import "lib.typ"` without `as` or a list of names calls the module after its file, so renaming the file writes `#import "tools.typ" as lib`. The `as` is left out when nothing needs it: the note and those that import it use neither the old name nor the new one, and the new one is a Typst identifier (`my tools` is not). A name that only might be used counts as used. An extra `as` changes nothing, a missing one breaks the note.
- **A computed path is no dependency in the index**, which only reads the note's text, so such a note is not under "Used by". The engine does know which files each compile read, by whatever path, and answers with the notes that read a file when it changes, so those open are compiled again too.
- **The engine outlives the vault**, and keeps files by their path in it, so it forgets them all when a vault is opened: the last one may have had others at the same paths.
