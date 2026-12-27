import type { MarkdownLinks } from "@rocky/client"

import { isMarkdownPath } from "./paths.ts"

/**
 * A link destination written for a Markdown link: spaces and the characters
 * that would end or confuse it are `%XX`-escaped, as Obsidian writes them
 * (`My%20Note.md`), and so is `|`, which would end a table's cell. The `#` of a heading fragment stays.
 */
export function encodeMarkdownDestination(target: string): string {
  return target.replace(
    /[ %()<>[\]\\|]/g,
    (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  )
}

/** The target a Markdown link's destination stands for: `My Note.md`. */
export function decodeMarkdownDestination(destination: string): string {
  try {
    return decodeURIComponent(destination)
  } catch {
    return destination
  }
}

/** What a wikilink shows: its alias, or its target as Obsidian writes it. */
export function wikiLinkLabel(target: string, alias?: string): string {
  return alias || target.replace(/^#/, "").replaceAll("#", " > ")
}

export type NoteLinkRequest = {
  /** The note the link goes in. */
  from: string
  /** How a link in a Markdown note is written (the workspace setting). */
  syntax?: MarkdownLinks
  /** The target the vault chose, in the syntax's form (`linkTarget`). */
  target: string
  /** The `#heading` after the target, or "". */
  fragment: string
  /** The selected text, which becomes the link's text, or "". */
  selection: string
  /** The linked file's name, for the text when nothing was selected. */
  name: string
}

/**
 * The text of a new link to a vault file: a Typst `#link` in a Typst note,
 * and in a Markdown note a wikilink or a Markdown link as the workspace
 * setting chooses (default wikilinks, as Obsidian).
 */
export function noteLinkText(request: NoteLinkRequest): string {
  const { from, target, fragment, selection, name } = request
  if (!isMarkdownPath(from)) {
    const text = selection || name.replace(/\.(typ|md|excalidraw)$/, "")
    return `#link("${target}${fragment}")[${text}]`
  }
  if (request.syntax === "markdown") {
    const text = selection || name.replace(/\.(typ|md|excalidraw)$/, "")
    return `[${text}](${encodeMarkdownDestination(`${target}${fragment}`)})`
  }
  return selection
    ? `[[${target}${fragment}|${selection}]]`
    : `[[${target}${fragment}]]`
}
