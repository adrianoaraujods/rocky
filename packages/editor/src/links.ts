// Rocky: links in rendered notes (ADR-0021, scheme-less per ADR-0030). A
// frame's SVG has each link as an `<a href="…">`. A chip, in this code, is the
// element of a link into the vault: a `#link` whose destination has no URL
// scheme. Here the editor marks each chip with what its target resolves to,
// and hands clicks on it to the host, which opens the target.

import { type Extension, Facet } from "@codemirror/state"

/**
 * Whether a link destination names something outside the vault: it begins
 * with a URL scheme — a letter, then letters, digits, `+`, `-` or `.`, then
 * `:` (the grammar of RFC 3986). `https:`, `mailto:` and the retired
 * `rocky:` scheme are external; a bare name, a path and a `#heading`
 * fragment are not.
 */
export function hasUrlScheme(dest: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(dest)
}

/** What a chip's target resolves to, as the editor shows it. */
export type LinkChipState = "resolved" | "missing" | "ambiguous"

/** How the host resolves and follows vault links in frames. */
export type RockyLinks = {
  /** The state of a link to `target` (the destination string). */
  resolve(target: string): Promise<LinkChipState>
  /**
   * The user clicked a chip linking to `target`. `chip` is where it is, to
   * place a popup next to (an ambiguous link's candidates). `newTab` is true
   * for a click that also held Ctrl (Cmd on macOS), or of the middle button:
   * they ask the host to open the target in a new tab.
   */
  follow(target: string, chip: Element, newTab: boolean): void
  /**
   * The user clicked a link to an `http(s)` address. Returns true when the
   * host took it (opened a web page tab, or the system browser when
   * `system` is true, for a click that also held Ctrl, Cmd or Shift); false
   * leaves the link to the browser's default, as before (issue #101).
   */
  openWeb?(url: string, system: boolean): boolean
  /**
   * The source text of the note `target` points to, or null when nothing
   * matches. When present, hovering a chip previews its target (#66).
   */
  preview?(target: string): Promise<string | null>
}

/**
 * The text a chip's hover preview shows: `null` says the target was not
 * found, otherwise the first `maxLines` non-empty lines of the note's source,
 * trimmed, with an ellipsis when they were left out.
 */
export function previewExcerpt(text: string | null, maxLines = 8): string {
  if (text === null) return "Note not found"
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  if (lines.length <= maxLines) return lines.join("\n")
  return `${lines.slice(0, maxLines).join("\n")}…`
}

export const rockyLinksFacet = Facet.define<RockyLinks, RockyLinks | null>({
  combine: (values) => values[0] ?? null,
})

/**
 * Marks the vault link chips in frames resolved, missing or ambiguous, and
 * follows them on click. Without it, chips show as resolved and a click does
 * nothing.
 */
export function rockyLinks(links: RockyLinks): Extension {
  return rockyLinksFacet.of(links)
}

/** The vault-link chip `event` happened on, if any. */
export function chipOf(event: Event): Element | null {
  const chip = (event.target as Element | null)?.closest?.("a[href]")
  const href = chip?.getAttribute("href")
  return chip != null && href != null && !hasUrlScheme(href) ? chip : null
}

/**
 * The address of the `http:` or `https:` link `event` happened on, as the URL
 * parser writes it; null for any other link, a vault chip included.
 */
export function webLinkOf(event: Event): string | null {
  const href = (event.target as Element | null)
    ?.closest?.("a[href]")
    ?.getAttribute("href")
  if (!href) return null
  try {
    const url = new URL(href)
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null
  } catch {
    return null
  }
}

/**
 * Where the link of `event` is on the page, to place a popup next to it: the
 * line of it under the pointer, when it takes several.
 */
export function linkPlaceOf(event: Event, chip: Element): Element {
  const { target } = event
  return target instanceof Element && target.localName === "rect"
    ? target
    : chip
}

/** The target of a chip found by `chipOf`: its whole href. */
export function chipTarget(chip: Element): string {
  return chip.getAttribute("href") ?? ""
}

/**
 * Gives every link in `container` the look of a link (`rocky-link`). Names each
 * chip after its target, and marks it with its state once `links` resolves it
 * (`data-link-state`).
 */
export function markChips(
  container: Element,
  links: Pick<RockyLinks, "resolve"> | null,
): void {
  for (const chip of container.querySelectorAll("a[href]")) {
    const target = chipTarget(chip)
    chip.classList.add("rocky-link")
    if (hasUrlScheme(target)) {
      // The text of a frame is drawn, so nothing else names its links.
      if (!chip.textContent) chip.setAttribute("aria-label", target)
      continue
    }
    chip.setAttribute("role", "link")
    chip.setAttribute("aria-label", target)
    if (!links) continue
    links.resolve(target).then(
      (state) => {
        chip.setAttribute("data-link-state", state)
        if (state === "resolved") chip.removeAttribute("aria-description")
        else chip.setAttribute("aria-description", describeLinkState(state))
      },
      () => chip.setAttribute("data-link-state", "missing"),
    )
  }
}

/** What a link that leads to no one place says of itself. */
export function describeLinkState(state: LinkChipState): string {
  return state === "missing"
    ? "Nothing in the vault matches this link"
    : "Several notes match this link"
}
