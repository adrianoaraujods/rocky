# Rocky

Rocky is an open-source app (Tauri: desktop and mobile) for a personal knowledge base: Trilium Notes' structure (a free-form tree, clones, attributes) stored as plain **Typst** files that stay yours even if the app goes away. Editing is live preview in the style of Typbase: every block is rendered except the one under the cursor. See [ADR-0013](docs/adr/0013-restart-tauri-and-typst-notes.md).

The glossary as it stood in the Markdown era is in [docs/archive/CONTEXT-markdown-era.md](docs/archive/CONTEXT-markdown-era.md).

## Language

**Vault**:
A root directory opened in Rocky. The folder tree on disk IS the hierarchy. A vault can be a broad folder (projects, documents, media, code), so notes can link to almost anything on the filesystem.
_Avoid_: Workspace, project, database

**Note**:
A single piece of authored content: one Typst file (`.typ`) inside the vault. Its identity is its name.
_Avoid_: Node, document, entry

**Note name**:
The identifier of a note, equal to its filename minus `.typ`. Uniqueness across the vault is a workspace setting (default: warn on collision).
_Avoid_: Title (a title is display text), slug

**Home**:
The one physical location of a note's file inside the vault. Every note has exactly one home (the vault root is a legal one); clone positions are extra. Moving the file re-homes the note; deleting the home deletes the file.
_Avoid_: Canonical position, original location, first clone

**Clone**:
A note that appears in more than one place in the tree: its home plus zero or more clone positions. A clone is not a copy: one identity, one file. Clone positions exist only in the tree overlay. _How a note declares them in Typst is open (was `parent:` frontmatter)._
_Avoid_: Symlink, copy, duplicate

**Tree overlay**:
The app's view of the vault: the real folder tree with clone edges injected as extra parents, while the disk keeps a single file.
_Avoid_: Virtual tree

**Vault index**:
A derived, rebuildable catalog in `.rocky/`: files keyed by vault-relative path plus the note-name registry. The filesystem stays the source of truth; the index can be regenerated at any time.
_Avoid_: Database, store, cache

**Kind**:
The index's classification of a file by what it is on disk: `note` (Typst) or `file` (everything else).
_Avoid_: Type

**Ignore pattern**:
A user-configured glob in `.rocky/settings.json` (beyond the built-in `.rocky/` and `.git/` excludes) that removes matching paths from watching, the index and the tree.
_Avoid_: Exclude

**Workspace setting**:
A preference scoped to the opened vault, stored in `.rocky/settings.json` (authoritative user config, not derived).
_Avoid_: Global setting

**Frame**:
The rendered output of one top-level block of a note, with the source byte range it came from. Live preview shows frames for every block except the one the cursor is in, which shows source (Typbase's model).
_Avoid_: Widget (a widget is the editor's container for a frame)

## Under review (Markdown-era terms)

These concepts were defined around Markdown syntax. Whether and how each survives in Typst is an open question in ADR-0013. Definitions are in the archived glossary.

- **Title**, **Alias**, **Attribute**, **Reserved property**: were YAML frontmatter keys. Typst has no frontmatter.
- **Tag**: was a note with `tag: true`, tagged by a wikilink.
- **Wikilink**, **Path link**, **Heading id**: were `[[Name]]`, `[[path]]` and `## Heading [#id]` syntax.
- **Folder note**: was `X/X.md`; likely `X/X.typ`.

## Architecture

**Local file store**: notes and their hierarchy live as real files and folders; `.rocky/` holds only the derived vault index and app config.
