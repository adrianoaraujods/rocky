import { hasUrlScheme } from "@rocky/editor"
import { parseWikiLink } from "remark-obsidian-md/syntax"

import { decodeMarkdownDestination } from "./link-text.ts"
import type { FrameLink } from "./plugin-frame.tsx"

/** Where a link is on the page, to place a popup next to it. */
export type LinkPlace = Pick<Element, "getBoundingClientRect">

/**
 * Opens the link of an element of a drawing, `[[Ideas]]`, a path or an address,
 * as a link in a note is. The drawing's frame says which: it is checked here.
 */
export function openDrawingLink(
  { link, beside, system, place }: FrameLink,
  host: {
    follow(target: string, place: LinkPlace, beside: boolean): void
    openWeb?(url: string, system: boolean): boolean
  },
  doc: Document = document,
) {
  const text = link.trim()
  const wiki = /^!?\[\[(.*?)\]\]/.exec(text)?.[1]
  const target =
    wiki === undefined ? text : (parseWikiLink(wiki)?.rawTarget ?? "")
  if (!target) return
  if (!hasUrlScheme(target)) {
    host.follow(
      wiki === undefined ? decodeMarkdownDestination(target) : target,
      place,
      beside,
    )
    return
  }
  if (!/^(https?:|mailto:|tel:)/i.test(target)) return
  if (/^https?:/i.test(target) && host.openWeb?.(target, beside || system))
    return
  // What a click on it in a note does, wherever Rocky runs.
  const anchor = doc.createElement("a")
  anchor.href = target
  anchor.target = "_blank"
  anchor.rel = "noopener noreferrer"
  anchor.hidden = true
  doc.body.append(anchor)
  anchor.click()
  anchor.remove()
}
