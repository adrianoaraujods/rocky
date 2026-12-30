---
status: accepted
---

# A vault shows before its notes are read, and the index is not kept on disk

The desktop app read every note before it showed anything. In a vault of 160,000 files the window stayed empty for 2.8 s, and for 3.4 s after the computer was started. The browser already listed the files first and read the notes behind them.

## Decision

- **The desktop app opens a vault as the browser does** (`Vault::open_listed`): the names of all files first, which takes 0.2 s, and the notes in the first sweep, a step at a time, with calls answered in between.
- **What needs the notes waits for them.** `Turn` in `rocky-core` says of each call whether it is answered at once, waits, or waits and holds up the later ones. Both shells go by it, and a call it does not know waits. So backlinks, links, search and renames never answer from half an index, and the interface needs no state for one: it shows that it is waiting, as for any slow answer.
- **The last vault is opened while the window is being made**, before the page asks for it. The tree is made ready then too, and is used only if nothing changed since.
- **The tree is sent without what the page can tell itself**: paths, the kind of plain files, empty folders' children. That is 6 MB in place of 22.
- **No index on disk.** The notes are read 0.2 s after the tree shows, or 0.6 s when nothing is in the disk cache.

## Considered options

- **An index on disk**, checked against each file's version. The check needs every file's size and time, and that listing is already a large part of what is left. It would save less than half a second, and bring a file that can be stale, damaged or of another version, for answers that decide which links a rename rewrites. It is worth another look when a vault takes seconds to read, such as one with far more text or on a slow disk.
- **Answering from what is read so far**, marked as incomplete: every view would need to show it, and a rename could not use it anyway.

## Consequences

- A new call to the core has to be put in `Turn` to be answered early.
- The server still reads everything before it answers: it is started once, and nobody watches it start.
