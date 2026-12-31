---
status: accepted
---

# Spelling is checked by Rocky, with Hunspell dictionaries in a worker

Rocky checks spelling itself, because the systems' web engines do not all let an app choose the languages or read their suggestions. The `spellbook` crate reads Hunspell dictionaries. It is compiled to wasm (`crates/rocky-spelling`) and runs in a Web Worker of its own (`packages/spelling`) on every platform, the desktop and Android too, as the Typst engine does (ADR-0015).

It is not in the vault core. The core runs on the server when the vault is there (ADR-0019), so each pause in typing would wait for the network, and a dictionary would be on the server and not on the device. The module is 0.3 MB and is loaded with the first language.

**A word is right when any chosen language has it, and none is called wrong until all of them are ready.** While one is missing, all its words would be underlined. So a dictionary that cannot be downloaded stops the checking, and Rocky says so.

**The languages are the vault's, the dictionaries the device's.** They come from LibreOffice's repository, at one commit, each file pinned by its SHA-256. IndexedDB keeps them, and the hash is worked out in wasm: Cache Storage and the browser's own hashes are not there on a page served over plain HTTP.

## What the prototype found

`spellbook` 0.4.0 calls itself alpha, so it was compared with Hunspell 1.7 before it was chosen, on word lists and the words of real texts, and timed on 300 made-up typing mistakes in each of the two languages. A dictionary is added to the list only after the same comparison of its words.

| | Portuguese (Brazil) | English (US) |
|---|---|---|
| Words given another verdict than Hunspell's | none in 282,000 | none in 104,000 |
| Load, in wasm | 114 ms | 21 ms |
| Memory | 21 MB (31 MB of wasm memory, both languages) | 2 MB |
| Look up a word, in wasm | 23 µs | 2 µs |
| Suggestions for a word, in wasm | median 23 ms, worst 381 ms (without `MAP`) | median 17 ms, worst 42 ms |

Hunspell's own program cuts words at some apostrophes and hyphens; the comparison had it take them whole. British English and European Portuguese agreed on every word too, and Spanish and French on all but two each.

**Suggestions need the `MAP` lines taken out of the dictionary.** With those of the Brazilian one, some words took 9 to 25 seconds: `spellbook` tries every combination of similar letters, and its limit on attempts starts anew at each letter. Without them the right word was still among the suggestions for 277 of 278 mistakes, but for only 157 of 250 words written without several of their accents (`abreviacao`), and it is the first suggestion less often than Hunspell's. Checking does not use those lines.

So Rocky takes the `MAP` lines out and uses them itself: it looks up the word with up to three of its letters replaced by similar ones, and stops after 4,000 words. It leaves out what `spellbook` splits into parts that are no words, and orders the rest by how easily each mistake is made, a missing accent before a wrong letter (`rank.ts`). Measured on the same words, in wasm:

| | Portuguese (Brazil) | Without several accents | English (US) |
|---|---|---|---|
| Right word among the five shown | 284 of 289 | 224 of 248 | 297 of 299 |
| Right word first | 233 | 222 | 249 |
| Time, median and worst | 33 and 431 ms | 50 and 279 ms | 19 and 47 ms |

Typing in a note of 10,000 lines took as long with two languages on as with none: 11 to 12 ms from key to screen in Markdown, and 5 to 7 ms in Typst (medians, Chromium).

## The user's own words

They are the vault's, in `.rocky/dictionary.txt`, and are compared in `@rocky/spelling`, outside the worker, so a word added is right at once in every open note. The vault core changes one line of the file at a time and leaves the others as they are, in what the file has by then. Nothing in `.rocky/` is in the index, so the watcher looks at this file after each sweep, once someone has read it, and tells of it as of any changed file.

## Considered Options

- **The web engine's own checking:** nothing to download, but no choice of languages in WebKitGTK or Android, and no way to read what it suggests.
- **Hunspell in C++, compiled to wasm:** the reference, but another toolchain to build and keep, for the same verdicts.
- **In the vault core, native on the desktop:** faster to load, but two ways to run it, and wrong for the server.

## Consequences

- Live preview shows a Typst block as the engine drew it, so its words are underlined only in the block being written and in source mode. The same goes for the cells of a Markdown table.
- Image descriptions, the names wikilinks show, and properties are not checked.
- A new version of a dictionary is a change to Rocky: a new commit and new hashes.
