---
status: accepted
---

# Links in spreadsheets are read and updated in the file's package, by the core

A note's backlinks name the cells that link to it, and the links in `.xlsx` and `.csv` files follow renames and moves. The spreadsheet plugin's page can already read and write both, but a workbook that it saves loses what it does not show (charts, pictures, pivot tables), and it is only there while a tab or an embed shows a sheet.

## Decision

- **The vault core reads the links itself**, as it does in notes, and again only when the file changed. A spreadsheet does not become a note for that (ADR-0027): it has no note name, properties or text in the search.
- **An update changes only the address in a sheet's relationships part.** Every other part of the `.xlsx` is copied as it is in the file, still compressed. In a `.csv`, only the link's target changes, and its field gets quotes only when the new name needs them.
- **The new file is read before it is written**, and must have the links it is meant to have. The one on disk is read again right before: if it is another by then, the update starts over from that.
- **A workbook is untrusted input.** Files over 64 MB, parts over 32 MB unpacked, and files over 512 MB unpacked in all are not read, nor is one with a DOCTYPE, ZIP64 or encryption. The core has its own small zip reader, which never panics: a panic would take the vault down with it in the browser.
- **What cannot be read, or is signed, is left alone.** The rename goes on, and the user is told which files it did not look into.

## Consequences

- Links of shapes and pictures, and those that a `HYPERLINK()` formula makes, are neither listed nor updated.
- The core and the page read `.csv` files each in their own way, so they share test cases (`csv-links.json`).
