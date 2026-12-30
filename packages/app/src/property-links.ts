import type { Client, PropertyValue, VaultDelta } from "@rocky/client"
import { type LinkChipState, hasUrlScheme } from "@rocky/editor"
import { parseWikiLink } from "remark-obsidian-md/syntax"
import { useCallback, useLayoutEffect, useMemo, useRef } from "react"

import type { LinkPlace } from "./drawing-link.ts"
import { wikiLinkLabel } from "./link-text.ts"
import type { PickerRequest } from "./use-link-picker.ts"
import { isWebUrl } from "./web-address.ts"

/** A link in the text of a property. */
export type PropertyLink = {
  /**
   * A link into the vault, a web address, or an entry of `parents`, which is a
   * bare name or path and may name a folder (ADR-0025).
   */
  kind: "vault" | "web" | "parent"
  target: string
  /** What the link shows. */
  label: string
}

/** What the properties of a note need to show, follow and make links. */
export type PropertyLinks = {
  /** What `link` leads to; a folder has nothing to open. */
  resolve(link: PropertyLink): Promise<LinkChipState | "folder">
  /** Follows a link into the vault; `newTab` as in a note. */
  follow(link: PropertyLink, place: LinkPlace, newTab: boolean): void
  /** Opens a web address; false leaves it to the browser. */
  openWeb(url: string, system: boolean): boolean
  /**
   * Has the user pick what to link to, and inserts it as `property` writes it.
   * None where there is nothing to pick from.
   */
  pick?(
    property: string,
    request: { insert(text: string): void; closed(): void },
  ): void
  /** Calls `changed` when links may lead elsewhere; the result stops it. */
  watch(changed: () => void): () => void
}

type Range = { from: number; to: number }

/** The wikilinks of a value, the innermost brackets as in `rocky-core`. */
const WIKILINK = /\[\[((?:(?!\[\[|\]\])[\s\S])*)\]\]/g
const ADDRESS = /https?:\/\/[^\s<>"]+/gi

/**
 * The items of a list written as `text`, which commas separate. Those in a
 * wikilink do not, and neither do those in an item of `had`, the list before
 * the edit, or of `picked`. `Rome, Italy` can be one item of `had` or two: the
 * reading that finds the most of `had` again, in its order, is taken.
 */
export function listItems(
  text: string,
  had: readonly string[],
  picked: readonly string[] = [],
): Range[] {
  const links = [...text.matchAll(WIKILINK)]
  const kept = [...had, ...picked]
    .filter((item) => item.includes(","))
    .toSorted((a, b) => b.length - a.length)
  const isAt = (item: string, from: number) =>
    text.startsWith(item, from) &&
    /^\s*(,|$)/.test(text.slice(from + item.length))
  /** Where the item at `from` ends, `known` characters of it being its own. */
  const endOf = (from: number, known = 0) => {
    let end = text.indexOf(",", from + known)
    for (const { index, 0: link } of links)
      if (end > index && end < index + link.length)
        end = text.indexOf(",", index + link.length)
    return end === -1 ? text.length : end
  }

  /** The items from one place on, and how much of `had` is among them. */
  type Reading = { found: number; item?: Range; rest?: Reading }
  const readings = new Map<string, Reading>()
  const matches = new Map<number, number[]>()
  /** Reads on at `start`, where the items of `had` before `next` are past. */
  const read = (start: number, next: number): Reading => {
    const from = start + (/^\s*/.exec(text.slice(start))?.[0].length ?? 0)
    if (from >= text.length) return { found: 0 }
    const key = `${from} ${next}`
    const known = readings.get(key)
    if (known) return known
    const upTo = (end: number, after: number, length: number): Reading => {
      const to = from + text.slice(from, end).trimEnd().length
      const rest = read(end + 1, after)
      return { found: length + rest.found, item: { from, to }, rest }
    }
    const whole = kept.find((item) => isAt(item, from))
    let best = upTo(endOf(from, whole?.length), next, 0)
    // Without a comma in an item there is only one reading.
    if (kept.length > 0) {
      let here = matches.get(from)
      if (!here) {
        here = had.flatMap((item, at) => (item && isAt(item, from) ? at : []))
        matches.set(from, here)
      }
      const tried = new Set<string>()
      for (const at of here) {
        const item = had[at] ?? ""
        if (at < next || tried.has(item)) continue
        tried.add(item)
        const reading = upTo(from + item.length, at + 1, item.length)
        if (reading.found > best.found) best = reading
      }
    }
    readings.set(key, best)
    return best
  }

  const items: Range[] = []
  for (let at: Reading | undefined = read(0, 0); at; at = at.rest)
    if (at.item && at.item.to > at.item.from) items.push(at.item)
  return items
}

/** An address without the punctuation of the sentence it is in. */
function trimAddress(address: string): string {
  let url = address
  for (;;) {
    const last = url.at(-1) ?? ""
    const closes = last === ")" && url.split(")").length > url.split("(").length
    if (!closes && !/[.,;:!?'\]]/.test(last)) return url
    url = url.slice(0, -1)
  }
}

/** The links in `text`, a value or one of its items, in order. */
function linksIn(text: string): (Range & { link: PropertyLink })[] {
  const found: (Range & { link: PropertyLink })[] = []
  let from = 0
  const addresses = (to: number) => {
    for (const { index, 0: match } of text.slice(from, to).matchAll(ADDRESS)) {
      const target = trimAddress(match)
      const start = from + index
      const link = { kind: "web", target, label: target } as const
      if (isWebUrl(target))
        found.push({ from: start, to: start + target.length, link })
    }
  }
  for (const { index, 0: match, 1: inner = "" } of text.matchAll(WIKILINK)) {
    const wiki = parseWikiLink(inner)
    const target = wiki?.rawTarget
    if (!target) continue
    // As in a note's text, only an address leads out of the vault.
    if (hasUrlScheme(target) && !isWebUrl(target)) continue
    addresses(index)
    from = index + match.length
    const kind = hasUrlScheme(target) ? "web" : "vault"
    const label = wikiLinkLabel(target, wiki?.alias)
    found.push({ from: index, to: from, link: { kind, target, label } })
  }
  addresses(text.length)
  return found
}

/**
 * The text of the property `key`, cut into plain text and links. `items` are
 * the ranges of its items when it is a list.
 */
export function propertyPieces(
  key: string,
  text: string,
  items: readonly Range[] = [{ from: 0, to: text.length }],
): (string | PropertyLink)[] {
  const pieces: (string | PropertyLink)[] = []
  let end = 0
  const add = (from: number, to: number, link: PropertyLink) => {
    if (from > end) pieces.push(text.slice(end, from))
    pieces.push(link)
    end = to
  }
  for (const { from, to } of items) {
    const item = text.slice(from, to)
    const links = linksIn(item)
    if (key === "parents" && links.length === 0 && !item.includes("[["))
      add(from, to, { kind: "parent", target: item, label: item })
    for (const found of links)
      add(from + found.from, from + found.to, found.link)
  }
  if (end < text.length) pieces.push(text.slice(end))
  return pieces
}

/** The part of the client that links in properties use. */
export type PropertyLinksClient = Pick<
  Client,
  "resolveLink" | "resolveParent"
> &
  Partial<Pick<Client, "linkTarget" | "watchVault">>

/**
 * What `property` of the note at `from` says to link to the file at `path`: a
 * wikilink, whatever links the note's text has (ADR-0031, ADR-0037), or in
 * `parents` a name or path (ADR-0025).
 */
async function linkText(
  client: PropertyLinksClient,
  from: string,
  property: string,
  path: string,
  fragment: string,
): Promise<string> {
  if (!client.linkTarget) throw new Error("no vault is open")
  let target = await client.linkTarget(from, path)
  const bare = target.replace(/\.md$/, "")
  if (bare !== target) {
    const found = await client.resolveLink(from, bare)
    if (found.status === "resolved" && found.path === path) target = bare
  }
  if (property !== "parents") {
    const text = `[[${target}${fragment}]]`
    const [link, more] = propertyPieces(property, text)
    const reads = typeof link !== "string" && link?.target === target + fragment
    if (reads && !more) return text
    throw new Error(`“${text}” cannot be read as a wikilink`)
  }
  // A folder can take the name of a note as a parent, not as a link.
  for (const parent of [target, `/${path}`]) {
    const found = await client.resolveParent(from, parent)
    if (found.status === "resolved" && found.path === path) return parent
  }
  throw new Error("only a note can be a parent")
}

/** For a file outside the vault, where only web addresses lead somewhere. */
export const NO_VAULT_LINKS: PropertyLinksClient = {
  resolveLink: async () => ({ status: "missing", heading: null }),
  resolveParent: async () => ({ status: "missing" }),
}

export type PropertyLinksOptions = {
  client: PropertyLinksClient
  /** The note. */
  path: string
  /** What Rocky itself does to the vault, which `watchVault` leaves out. */
  writes?: {
    subscribe(listener: (delta: VaultDelta) => void): () => void
  }
  onFollowLink?: (target: string, place: LinkPlace, newTab: boolean) => void
  onOpenWebLink?: (url: string, system: boolean) => boolean
  /** Opens the link picker. */
  onPickLink?: (request: PickerRequest) => void
}

/** The links in the properties of the note at `path`. */
export function usePropertyLinks({
  client,
  path,
  writes,
  onFollowLink,
  onOpenWebLink,
  onPickLink,
}: PropertyLinksOptions): PropertyLinks {
  // Read as a link is used: new callbacks do not have the links read again.
  const actions = useRef({ onFollowLink, onOpenWebLink, onPickLink })
  useLayoutEffect(() => {
    actions.current = { onFollowLink, onOpenWebLink, onPickLink }
  })
  const picks = onPickLink !== undefined
  return useMemo(
    () => ({
      resolve: async ({ kind, target }) =>
        kind === "parent"
          ? (await client.resolveParent(path, target)).status
          : (await client.resolveLink(path, target)).status,
      follow({ kind, target }, place, newTab) {
        const go = (to: string) =>
          actions.current.onFollowLink?.(to, place, newTab)
        if (kind !== "parent") return go(target)
        // Where it leads, a link says from the root of the vault. What leads
        // nowhere is followed as it is, which says so.
        client.resolveParent(path, target).then(
          (found) =>
            go(found.status === "resolved" ? `/${found.path}` : target),
          () => go(target),
        )
      },
      openWeb: (url, system) =>
        actions.current.onOpenWebLink?.(url, system) ?? false,
      pick: picks
        ? (property, { insert, closed }) =>
            actions.current.onPickLink?.({
              headings: property !== "parents",
              async pick(picked, heading) {
                const fragment = heading
                  ? `#${heading.label ?? heading.text}`
                  : ""
                const text = await linkText(
                  client,
                  path,
                  property,
                  picked,
                  fragment,
                )
                return () => insert(text)
              },
              closed,
            })
        : undefined,
      watch(changed) {
        // A changed note may have another alias.
        const stops = [client.watchVault?.(changed), writes?.subscribe(changed)]
        return () => {
          for (const stop of stops) stop?.()
        }
      },
    }),
    [client, path, writes, picks],
  )
}

/**
 * `links`, followed only once the edit being written to the note is in it:
 * another note may take its place on the screen. When it cannot be written the
 * note stays, with the text that was typed. `track` takes each write.
 */
export function useFollowedAfter(links: PropertyLinks | undefined): {
  links: PropertyLinks | undefined
  track: (write: Promise<unknown>) => void
} {
  // Whether the last write was done, while it is under way.
  const writing = useRef<Promise<boolean>>(undefined)
  const track = useCallback((write: Promise<unknown>) => {
    const settled = (done: boolean) => {
      if (writing.current === current) writing.current = undefined
      return done
    }
    const current: Promise<boolean> = write.then(
      () => settled(true),
      () => settled(false),
    )
    writing.current = current
  }, [])
  const followed = useMemo(
    () =>
      links && {
        ...links,
        follow(...link: Parameters<PropertyLinks["follow"]>) {
          if (!writing.current) return links.follow(...link)
          void writing.current.then((done) => done && links.follow(...link))
        },
        openWeb(url: string, system: boolean) {
          if (!writing.current) return links.openWeb(url, system)
          void writing.current.then((done) => {
            if (done && !links.openWeb(url, system))
              window.open(url, "_blank", "noopener,noreferrer")
          })
          return true
        },
      },
    [links],
  )
  return { links: followed, track }
}

/** A property's value as one line of text. */
export function propertyText(value: PropertyValue): string {
  if (value === null) return ""
  if (Array.isArray(value) && value.every(isScalar))
    return value.map((item) => propertyText(item)).join(", ")
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

export function isScalar(value: PropertyValue): boolean {
  return value === null || typeof value !== "object"
}
