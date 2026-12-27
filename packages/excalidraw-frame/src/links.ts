/**
 * Links of elements, as the file holds them: a wikilink, a path as in a
 * Markdown link, or an address (`drawing-link.ts` in the app reads them, and
 * `drawing.rs` in the core). Pure, so it is tested without Excalidraw.
 */

/** What a wikilink cannot have in it. */
const NOT_IN_WIKILINK = /[[\]|\\\r\n]/

/** A wikilink that starts like this is read as an address. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i

/** What a path cannot have in it, or would read as something else. */
const ESCAPED = /[%#?:"<>[\]{}|^`\\\s]/g

const escaped = (path: string) =>
  path.replace(ESCAPED, (character) => encodeURIComponent(character))

/**
 * The link to what the user picked; nothing for a file with `#` in its path,
 * after which comes a heading.
 */
export function linkTo(picked: RockyPicked): string | undefined {
  if ("address" in picked) return picked.address
  const { target, path, heading } = picked
  if (path.includes("#")) return undefined
  const to = heading ? `${target}#${heading}` : target
  if (!NOT_IN_WIKILINK.test(to) && !SCHEME.test(to)) return `[[${to}]]`
  // Without this it would be a name to find anywhere in the vault.
  const from = path.startsWith("../") ? "" : "./"
  return from + escaped(path) + (heading ? `#${escaped(heading)}` : "")
}

/** What a text that is only a link to `picked` says. */
export const nameOf = (picked: RockyPicked) =>
  "address" in picked ? picked.address : picked.name

/**
 * Where the `[[` is that was just typed in a text, if that is what made
 * `before` into `now`.
 */
export function typedBrackets(before: string, now: string): number | undefined {
  for (let at = now.indexOf("[["); at >= 0; at = now.indexOf("[[", at + 1)) {
    const [start, end] = [now.slice(0, at), now.slice(at + 2)]
    if (start.endsWith("[") || end.startsWith("[")) continue
    if (before === `${start}[${end}` || before === start + end) return at
  }
  return undefined
}
