---
status: accepted
---

# Note links are plain relative links, without a `rocky:` scheme

Supersedes [ADR-0021](0021-rocky-scheme-links.md).

A link whose target has no URL scheme is a link into the vault; a target with a scheme (`https:`, `mailto:`) is external. In a Typst note that is `#link("Ideas")[text]`; in a Markdown note, `[text](Ideas.md)` (ADR-0031). Typst 0.15.1 compiles all of these (tested): `#link("Ideas")`, `#link("My Note")`, `#link("/Work/Ideas.typ")`, `#link("../Work/Ideas.typ#intro")`.

The target grammar is ADR-0021's without the prefix:

- a **note name** (`Ideas`, or `My Note`): no `/`, so it is looked up by name across the **whole vault**, however deep the note is, as in Obsidian, and by alias only when nothing has the name. A name in another case matches when none has the case written. The note's extension may be written (`Ideas.typ`, `Ideas.md`) or left out;
- the **shortest unique path** when the name alone is ambiguous (`Work/Ideas`);
- a **vault-root path** with a leading slash (`/Work/Ideas.typ`);
- a **relative path** starting with `./` or `../` (`../Work/Ideas.typ`).

A `#heading` may follow, matching a label first and then the heading's text. A target that matches several notes is shown as ambiguous and never resolved silently. Which form new links get stays a workspace setting, defaulting to the shortest. Note names still may not contain `#` or the characters Windows forbids.

`rocky:` links are **not** read any more. They are left in the file as text, and the vault index ignores them.

## Considered Options

- **Keep `rocky:`:** marks vault links unambiguously, but it is noise in every link, and in Markdown it would differ from Obsidian, which writes plain relative links.
- **Read `rocky:` too, or offer a command that rewrites old links:** only the MVP's own vaults have them, so it isn't worth the code.

## Consequences

- Every link, into the vault or not, looks like the text around it in the primary colour (#113). The prelude only sets that colour, so a note's own `show link` rule can change it; the app draws the underlines and the missing and ambiguous states over the frame.
- The vault index, the link picker and link rewriting on rename all switch to scheme-less targets.
- A plain Typst compile or export turns vault links into relative URLs. They don't work outside Rocky either way, and relative links are closer to useful in an HTML export.
- A relative web path can't be linked from a note without writing its full URL. Notes rarely need that.
- Links to the same note from Typst and Markdown notes share one grammar and one resolver.
