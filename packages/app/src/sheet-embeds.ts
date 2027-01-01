import type { Client, MarkdownLinks } from "@rocky/client"

import { encodeMarkdownDestination } from "./link-text.ts"
import { relativePath } from "./paths.ts"

/** What a wikilink cannot have in its target: it would end there, or lead elsewhere. */
const NOT_IN_WIKILINK = /[[\]|\\\n]|%%/

/** Whether a wikilink can have `target`, which a Markdown link always can. */
export const fitsWikilink = (target: string) => !NOT_IN_WIKILINK.test(target)

/** What shows the file that `target` leads to in a Markdown note. */
export function embedText(
  target: string,
  syntax: MarkdownLinks | undefined,
): string {
  return syntax === "markdown" || !fitsWikilink(target)
    ? `![](${encodeMarkdownDestination(target)})`
    : `![[${target}]]`
}

type EmbedRequest = {
  client: Pick<Client, "linkTarget">
  /** How a link in a Markdown note is written (the workspace setting). */
  syntax: MarkdownLinks | undefined
  path: string
  place: string
}

/** How many texts are remembered, as one is made each time the menu opens. */
const REMEMBERED = 50

/**
 * The texts that embed cells of spreadsheets in Markdown notes, made before it
 * is known where they are pasted.
 */
export function sheetEmbeds() {
  /** Those of a vault whose links are relative to their note. */
  const relative = new Map<string, Omit<EmbedRequest, "client">>()
  return {
    /** What embeds `place` of the spreadsheet at `path`. */
    async textFor({ client, ...request }: EmbedRequest): Promise<string> {
      const { path, place, syntax } = request
      const own = await client.linkTarget(path, path)
      const isRelative = own.startsWith("./")
      // From the vault's root, it leads there from a note in any folder.
      const target = isRelative ? `/${path}` : own
      if (target.includes("#"))
        throw new Error(
          "a link cannot lead to a file or folder with # in its name",
        )
      const text = embedText(`${target}#${place}`, syntax)
      relative.delete(text)
      if (isRelative) relative.set(text, request)
      if (relative.size > REMEMBERED)
        relative.delete(relative.keys().next().value ?? "")
      return text
    },
    /** The text to put in the note at `from` when `text` is pasted there. */
    pasted(text: string, from: string): string {
      const known = relative.get(text)
      if (!known) return text
      const path = relativePath(from, known.path)
      const target = path.startsWith("../") ? path : `./${path}`
      return embedText(`${target}#${known.place}`, known.syntax)
    },
  }
}
