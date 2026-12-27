import type { Client, MarkdownLinks } from "@rocky/client"

import { encodeMarkdownDestination } from "./link-text.ts"
import { relativePath } from "./paths.ts"

/** What a wikilink cannot have in its target: it would end there, or lead elsewhere. */
const NOT_IN_WIKILINK = /[[\]|\\\n]|%%/

/** Whether a wikilink can have `target`, which a Markdown link always can. */
export const fitsWikilink = (target: string) => !NOT_IN_WIKILINK.test(target)

function embedText(target: string, syntax: MarkdownLinks | undefined): string {
  return syntax === "markdown" || !fitsWikilink(target)
    ? `![](${encodeMarkdownDestination(target)})`
    : `![[${target}]]`
}

/**
 * The texts that embed cells of spreadsheets in Markdown notes, made before it
 * is known where they are pasted.
 */
export function sheetEmbeds(
  client: () => Pick<Client, "linkTarget"> | undefined,
  syntax: () => MarkdownLinks | undefined,
) {
  /** The last one, when the vault's links are relative to their note. */
  let relative: { text: string; path: string; place: string } | undefined
  return {
    /** What embeds `place` of the spreadsheet at `path`. */
    async textFor(path: string, place: string): Promise<string> {
      const current = client()
      if (!current) throw new Error("no vault is open")
      const own = await current.linkTarget(path, path)
      const isRelative = own.startsWith("./")
      // From the vault's root, it leads there from a note in any folder.
      const target = isRelative ? `/${path}` : own
      if (target.includes("#"))
        throw new Error(
          "a link cannot lead to a file or folder with # in its name",
        )
      const text = embedText(`${target}#${place}`, syntax())
      relative = isRelative ? { text, path, place } : undefined
      return text
    },
    /** The text to put in the note at `from` when `text` is pasted there. */
    pasted(text: string, from: string): string {
      if (!relative || text !== relative.text) return text
      const path = relativePath(from, relative.path)
      const target = path.startsWith("../") ? path : `./${path}`
      return embedText(`${target}#${relative.place}`, syntax())
    },
  }
}

export type SheetEmbeds = ReturnType<typeof sheetEmbeds>
