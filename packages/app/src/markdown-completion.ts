import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  pickedCompletion,
} from "@codemirror/autocomplete"
import type { Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { Client } from "@rocky/client"
import { hasUrlScheme } from "@rocky/editor"

import type { Tables } from "./frame-tables.ts"
import {
  decodeMarkdownDestination,
  encodeMarkdownDestination,
} from "./link-text.ts"
import { isMarkdownPath, isSpreadsheetPath } from "./paths.ts"
import { fitsWikilink } from "./sheet-embeds.ts"

/** A heading or a sheet: its name, and what a link to it has after `#`. */
export type LinkPlaceName = { name: string; place: string }

/** The places in the file that `target` names; "" is the note itself. */
export type LinkPlaces = (target: string) => Promise<LinkPlaceName[]>

/** The start of a link or embed up to the cursor: what it names, and after `#`. */
const WIKILINK = /(!?)\[\[([^[\]|#]*)#([^[\]|]*)$/
const MARKDOWN_LINK = /!?\[[^\]]*\]\(([^()\s#<>]*)#([^()\s<>]*)$/

/** What a link has from the cursor to its end, if it is closed. */
const REST_OF_WIKILINK = /^[^[\]|]*(?=\||\]\])/
const REST_OF_MARKDOWN_LINK = /^[^()\s<>]*(?=\))/
/** The cells at the end of a sheet range. */
const CELLS = /!(?=[$a-z\d])\$?[a-z]{0,3}\$?\d*(:\$?[a-z]{0,3}\$?\d*)?$/i

/** The list, as the app's menus are. */
const listLook = EditorView.theme({
  ".cm-tooltip.cm-tooltip-autocomplete": {
    padding: "0.25rem",
    color: "var(--popover-foreground)",
    backgroundColor: "var(--popover)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius)",
    boxShadow: "0 4px 12px rgb(0 0 0 / 0.12)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    minWidth: "10rem",
    maxHeight: "16rem",
    fontFamily: "var(--font-sans, sans-serif)",
    fontSize: "0.875rem",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
    padding: "0.25rem 0.5rem",
    lineHeight: "1.25rem",
    borderRadius: "calc(var(--radius) * 0.6)",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    color: "var(--accent-foreground)",
    backgroundColor: "var(--accent)",
  },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
})

/** Lists the headings or sheets of a file after `#` in a link of a note. */
export function linkCompletions(places: LinkPlaces): Extension {
  const source = completionSource(places)
  return [
    // Nothing else: the Markdown language would offer HTML tags.
    autocompletion({ override: [source], icons: false }),
    listLook,
  ]
}

/**
 * What a link to a heading of a Markdown note goes without, as in Obsidian. One
 * of a Typst note is found by its exact text only.
 */
const NOT_IN_HEADING = /[[\]|#^\\]|%%/g

/** The headings or sheets of what `target` names in the note at `from`. */
export async function placesIn(
  client: Pick<Client, "resolveLink" | "readFile"> &
    Partial<Pick<Client, "noteHeadings">>,
  from: string,
  target: string,
  tables: Pick<Tables, "sheets"> | undefined,
): Promise<LinkPlaceName[]> {
  try {
    const found =
      target === ""
        ? { status: "resolved" as const, path: from }
        : await client.resolveLink(from, target)
    if (found.status !== "resolved") return []
    const { path } = found
    if (!isSpreadsheetPath(path)) {
      const headings = (await client.noteHeadings?.(path)) ?? []
      return headings.map(({ label, text }) => {
        const place = isMarkdownPath(path)
          ? text.replace(NOT_IN_HEADING, " ").replace(/\s+/g, " ").trim()
          : text
        return { name: label ?? text, place: label ?? place }
      })
    }
    // The one sheet of a `.csv` file is not named.
    if (/\.csv$/i.test(path)) return []
    const bytes = tables && (await client.readFile(path))
    return bytes ? await tables.sheets({ path, bytes }) : []
  } catch {
    // The embed itself says what is wrong with its file.
    return []
  }
}

function completionSource(places: LinkPlaces) {
  return async (
    context: CompletionContext,
  ): Promise<CompletionResult | null> => {
    const { state, pos } = context
    // What is typed in a table's cell is typed in the note too.
    if (!context.view?.hasFocus) return null
    const before = state.sliceDoc(state.doc.lineAt(pos).from, pos)
    const wiki = WIKILINK.exec(before)
    const [, written, typed] = wiki?.slice(1) ??
      MARKDOWN_LINK.exec(before) ?? [undefined, undefined, undefined]
    if (written === undefined || typed === undefined) return null
    const target = wiki ? written : decodeMarkdownDestination(written)
    if (hasUrlScheme(target)) return null
    const names = await places(target)
    if (context.aborted || names.length === 0) return null
    // A quote typed before a sheet's name is not part of it.
    const quote = typed.startsWith("'") ? 1 : 0
    /** From where the link starts to where the name does. */
    const lead = (wiki?.[0].length ?? 0) - typed.length + quote
    const write =
      (place: string): Apply =>
      (view, completion, from, to) => {
        // What is typed after may have moved it all since the names were read.
        const { doc } = view.state
        const after = doc.sliceString(to, doc.lineAt(to).to)
        const [old = ""] =
          (wiki ? REST_OF_WIKILINK : REST_OF_MARKDOWN_LINK).exec(after) ?? []
        // The cells named after the old name stay.
        const whole = place + (CELLS.exec(old)?.[0] ?? "")
        const end = to + old.length
        if (wiki && !fitsWikilink(place)) {
          const link = { isEmbed: wiki[1] === "!", target, place: whole }
          asMarkdownLink(view, completion, from - lead, end, link)
          return
        }
        const text = wiki ? whole : encodeMarkdownDestination(whole)
        put(view, completion, {
          from: from - quote,
          to: end,
          text,
          caret: text.length,
        })
      }
    return {
      from: pos - typed.length + quote,
      options: names.map(
        ({ name, place }, index): Completion => ({
          label: name,
          sortText: String(index).padStart(6, "0"),
          apply: write(place),
        }),
      ),
      validFor: (text: string) =>
        !(wiki ? /^'|[[\]|]/ : /^'|[[\]|()<>\s]/).test(text),
    }
  }
}

type Apply = Exclude<Completion["apply"], string | undefined>

/** Writes the wikilink from `from` as a Markdown link, which any name fits. */
function asMarkdownLink(
  view: EditorView,
  completion: Completion,
  from: number,
  to: number,
  {
    isEmbed,
    target,
    place,
  }: { isEmbed: boolean; target: string; place: string },
) {
  const { doc } = view.state
  const rest = doc.sliceString(to, doc.lineAt(to).to)
  const [end = "", alias] = /^(?:\|([^\]]*))?\]\]/.exec(rest) ?? []
  const label = alias ?? (isEmbed ? "" : target)
  const text = `${isEmbed ? "!" : ""}[${label}](${encodeMarkdownDestination(`${target}#${place}`)})`
  put(view, completion, {
    from,
    to: to + end.length,
    text,
    caret: text.length - 1,
  })
}

function put(
  view: EditorView,
  completion: Completion,
  change: { from: number; to: number; text: string; caret: number },
) {
  const { from, to, text, caret } = change
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + caret },
    annotations: pickedCompletion.of(completion),
    userEvent: "input.complete",
    scrollIntoView: true,
  })
}
