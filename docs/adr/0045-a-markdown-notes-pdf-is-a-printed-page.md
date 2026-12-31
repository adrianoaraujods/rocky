---
status: accepted
---

# A Markdown note's PDF is a printed page

"Export to PDF…" makes an HTML page of a Markdown note (`markdown-page.ts`) and has the web engine print it. Typst is not used: the note must look like its preview, and a page can share the preview's style sheets.

Live preview has only the lines on screen, so the page is made from the note's syntax tree, with `remark-rehype`. It is one document with its styles, fonts and pictures inside, and reads nothing from elsewhere. It is always light. Properties and comments are left out, folded callouts are open, and footnotes are at the end.

**Nothing in a note runs in it.** HTML tags in the note are text, as in live preview. The page also has a content security policy without scripts, its frame is sandboxed without them, and on Linux its webview has JavaScript off.

**Links to the web are links. Links into the vault are plain text**, because a PDF is read where the vault is not. Footnote numbers are not links either: Firefox made them links to the app's own address.

## How each engine prints

| Where | How | Known from |
|---|---|---|
| Browsers | `print()` on a hidden frame, which opens the browser's dialog | Run in Chromium and Firefox. Safari not tested |
| Linux desktop | `print_page` prints to a file in a webview without a window, with no dialog; then Rocky's save dialog | Run in the real app, WebKitGTK 2.54 |
| Windows desktop | The same frame and dialog as in a browser | Read in wry's source, not run |
| macOS desktop | No menu item: wry prints only a window's own page | Read in the sources of Tauri and wry, not run |
| Android | No menu item: no way to print was found in wry | Not run |

## What WebKitGTK needs

All of these were seen in its PDFs, and only `print_page` pages get the last three (`webkit-page.ts`):

- It ignores the margins of `@page`, so `print_page.rs` sets them on the paper.
- It has no `break-after: avoid`. A heading reserves room below itself that takes no space, in every engine.
- It writes no links. Each link gets a background too faint to see, whose colour is its number; `pdf_links.rs` finds those in the PDF and adds the links.
- It splits table rows between pages. Each row becomes a table of its own, with the column widths measured first. A table with a cell over several rows stays as it is, so its rows can still be split.
- Ligatures and digits of equal width cannot be searched or copied. The page has neither.

## Rejected

- Converting the note to Typst: a second look to maintain, without the vault's CSS snippets.
- Printing the app's own window with everything else hidden: WebKitGTK prints only a webview's main page, so the app itself would have to become the note.
- A PDF library in JavaScript: it would lay out text again, unlike the preview.
