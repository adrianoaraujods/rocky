// Rocky: link chips (ADR-0021). The engine's prelude draws every `rocky:`
// link as a chip, and the frame's SVG keeps it as an `<a href="rocky:…">`.
// Here the editor marks each chip with what its target resolves to, and hands
// clicks on it to the host, which opens the target.

import { type Extension, Facet } from "@codemirror/state"

const SCHEME = "rocky:"

/** What a chip's target resolves to, as the editor shows it. */
export type LinkChipState = "resolved" | "missing" | "ambiguous"

/** How the host resolves and follows `rocky:` links in frames. */
export type RockyLinks = {
  /** The state of a link to `target` (the text after `rocky:`). */
  resolve(target: string): Promise<LinkChipState>
  /**
   * The user clicked a chip linking to `target`. `chip` is its element, to
   * place a popup next to (an ambiguous link's candidates). `beside` is true
   * when the click also held Ctrl (Cmd on macOS), asking the host to open
   * the target in a panel beside the current one (#66).
   */
  follow(target: string, chip: Element, beside: boolean): void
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
 * Marks the `rocky:` link chips in frames resolved, missing or ambiguous, and
 * follows them on click. Without it, chips show as resolved and a click does
 * nothing.
 */
export function rockyLinks(links: RockyLinks): Extension {
  return rockyLinksFacet.of(links)
}

/** The `rocky:` chip `event` happened on, if any. */
export function chipOf(event: Event): Element | null {
  const chip = (event.target as Element | null)?.closest?.("a[href]")
  return chip?.getAttribute("href")?.startsWith(SCHEME) ? chip : null
}

/** The target of a chip found by `chipOf`. */
export function chipTarget(chip: Element): string {
  return (chip.getAttribute("href") ?? "").slice(SCHEME.length)
}

/**
 * Names each `rocky:` chip in a frame's DOM after its target, and marks it
 * with its state once `links` resolves it (`data-link-state`).
 */
export function markChips(container: Element, links: RockyLinks | null): void {
  for (const chip of container.querySelectorAll(`a[href^="${SCHEME}"]`)) {
    const target = chipTarget(chip)
    chip.classList.add("rocky-link")
    chip.setAttribute("role", "link")
    chip.setAttribute("aria-label", target)
    if (!links) continue
    links.resolve(target).then(
      (state) => {
        chip.setAttribute("data-link-state", state)
        if (state === "resolved") chip.removeAttribute("aria-description")
        else chip.setAttribute("aria-description", describe(state))
      },
      () => chip.setAttribute("data-link-state", "missing"),
    )
  }
}

function describe(state: LinkChipState): string {
  return state === "missing"
    ? "Nothing in the vault matches this link"
    : "Several notes match this link"
}
