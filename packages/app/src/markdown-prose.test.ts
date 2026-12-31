import { EditorState } from "@codemirror/state"
import { obsidianMd } from "codemirror-obsidian-md/editor"
import { expect, it } from "vitest"

import { parseMarkdownPreview } from "./markdown-parse.ts"
import { markdownProse } from "./markdown-prose.ts"

/** The pieces of prose of a note, blank ones left out. */
async function prose(doc: string) {
  const state = EditorState.create({
    doc,
    extensions: obsidianMd(doc, { parser: parseMarkdownPreview }),
  })
  const spans = await markdownProse.read(state)
  return spans
    .map(({ from, to }) => state.sliceDoc(from, to).trim())
    .filter(Boolean)
}

it("is the text of paragraphs, headings, lists, quotes and footnotes", async () => {
  expect(
    await prose(
      "# A *title*\n\nNão é d'água.^[A note]\n\n- one\n- [ ] two\n\n> [!tip] Three\n> four\n\nfive[^1] ^block\n\n[^1]: six\n",
    ),
  ).toEqual([
    "A",
    "title",
    "Não é d'água.",
    "A note",
    "one",
    "two",
    "Three\n> four",
    "five",
    "six",
  ])
})

it("is the text in a table's cells, wherever the table is", async () => {
  expect(
    await prose(
      "---\ntitle: x\n---\n\nintro\n\n| a **b** | `c` |\n|---|---|\n| [d](e) | f |\n",
    ),
  ).toEqual(["intro", "a", "b", "d", "f"])
})

it("leaves out properties, code, maths, links' targets, HTML and comments", async () => {
  expect(
    await prose(
      [
        "---",
        "titel: Tytle",
        "---",
        "say `cdoe` $alhpa$ [shown](targt.md 'titel') [[Naem|aliass]] ![[fiel.png]] %%hiden%% <!-- hiden --> a&nbsp;b",
        "",
        "```js",
        "cosnt",
        "```",
        "",
        "$$",
        "gmama",
        "$$",
        "",
        "%%",
        "hiden",
        "",
        "too",
        "%%",
        "",
        '<div class="wdie">',
        "</div>",
        "",
        "[refrence]: https://exampel.com",
      ].join("\n"),
    ),
  ).toEqual(["say", "shown", "a", "b"])
})
