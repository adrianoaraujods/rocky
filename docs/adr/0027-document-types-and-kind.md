---
status: accepted
---

# Document types decide how content is shown; kind only says what is a note

Rocky will open more than Typst notes: images, code, PDFs, Markdown notes, drawings, spreadsheets and web pages. Each of these is a **document type**, built in or contributed by a plugin. A document type matches content (by file extension, or by URL for web pages), supplies how it is shown in a tab, and declares whether its files are **notes**.

**Kind** stays two-valued (`note | file`) and keeps its one job: deciding which files take part in the vault's rules (note names, properties, links, clones, folder notes, dependencies). A file's kind is looked up from its document type instead of being hard-coded to `.typ`. A note name is the filename minus its extension.

Typst and Markdown notes can live in the same vault. They share one note-name space (`Ideas.typ` and `Ideas.md` collide), one link-target grammar and resolver (`#link("rocky:Ideas")` and `[Ideas](rocky:Ideas)` resolve the same way), and one properties schema (YAML with the same reserved keys, in `/*---` … `---*/` for Typst and `---` frontmatter for Markdown). Each vault has a default note type for new notes. Embeds across the two formats come later.

The vault index lists **every** file with its path and document type, and reads the contents of **notes** only. Plugins may later extract text from other document types (PDF text, OCR) as an opt-in.

The MVP ships with Typst as the only document type. Only the lookup is built now; the plugin registry and the other types are in the post-MVP spec.

## Considered Options

- **One concept for both (a fine-grained kind such as `note | image | pdf | …` that views key on):** mixes vault semantics with presentation. One file can be shown several ways (a Typst note in the live editor or as raw source), and `rocky-core` would have to know about every viewer a plugin adds.
- **Only one note format per vault, chosen at setup:** avoids cross-format rules, but a Markdown user who needs to write one paper in Typst would have to keep it in a different vault.
- **Use the file system itself as the index:** the file system stays the source of truth, but backlinks, name and alias lookup and search need a reverse map built by parsing notes, and walking the tree is slow on browser storage and on the server.

## Consequences

- `rocky-core` stops hard-coding `.typ` in name rules, note creation and the tree. No Markdown code is written for the MVP.
- Markdown notes, when they come, need their own version of ADR-0020 (properties) and ADR-0021 (links) that reuses the same grammar and schema.
- Links can already point at any file (path links). Kind never limited what can be linked.
