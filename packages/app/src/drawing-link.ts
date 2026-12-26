import { hasUrlScheme } from "@rocky/editor"
import { parseWikiLink } from "remark-obsidian-md/syntax"

import { decodeMarkdownDestination } from "./link-text.ts"
import type { FrameLink } from "./plugin-frame.tsx"

/** Where a link is on the page, to place a popup next to it. */
export type LinkPlace = Pick<Element, "getBoundingClientRect">

/**
 * Where a page's link, `[[Ideas]]`, a path or an address, leads: into the
 * vault, or to an address.
 */
function targetOf(link: string): { inVault?: string; address?: string } {
  const text = link.trim()
  const wiki = /^!?\[\[(.*?)\]\]/.exec(text)?.[1]
  const target =
    wiki === undefined ? text : (parseWikiLink(wiki)?.rawTarget ?? "")
  if (!target) return {}
  if (hasUrlScheme(target)) return { address: target }
  return {
    inVault: wiki === undefined ? decodeMarkdownDestination(target) : target,
  }
}

/** The target in the vault of a page's link, when that is where it leads. */
export const vaultTargetOf = (link: string): string | undefined =>
  targetOf(link).inVault

/**
 * Opens the link of an element of a drawing, or of a spreadsheet's cell, as a
 * link in a note is. The page's frame says which: it is checked here.
 */
export function openDrawingLink(
  { link, beside, system, place }: FrameLink,
  host: {
    follow(target: string, place: LinkPlace, newTab: boolean): void
    openWeb?(url: string, system: boolean): boolean
  },
  doc: Document = document,
) {
  const { inVault, address } = targetOf(link)
  if (inVault) host.follow(inVault, place, beside)
  if (!address) return
  if (!/^(https?:|mailto:|tel:)/i.test(address)) return
  if (/^https?:/i.test(address) && host.openWeb?.(address, beside || system))
    return
  // What a click on it in a note does, wherever Rocky runs.
  const anchor = doc.createElement("a")
  anchor.href = address
  anchor.target = "_blank"
  anchor.rel = "noopener noreferrer"
  anchor.hidden = true
  doc.body.append(anchor)
  anchor.click()
  anchor.remove()
}
