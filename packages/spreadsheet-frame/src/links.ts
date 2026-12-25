/**
 * Links of cells, as the files hold them: in an `.xlsx` file a hyperlink, whose
 * address is from the workbook's folder; in a `.csv` file the cell's text,
 * `[[Ideas]]` or a web address. Pure, so it is tested without the editor.
 */

/** What an address cannot have in it, or would read as something else. */
const ESCAPED = /[%#?:"<>[\]{}|^`\\\s]/g

const escaped = (path: string) =>
  path.replace(ESCAPED, (character) => encodeURIComponent(character))

function unescaped(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    // Not escaped by whoever wrote it.
    return path
  }
}

/** The address of a hyperlink to what the user picked. */
export function hyperlinkTo({ path, heading }: RockyPickedLink): string {
  return escaped(path) + (heading ? `#${heading}` : "")
}

/** What Rocky opens: a link, or a place in the workbook itself. */
export type Destination =
  | { link: string; place?: undefined }
  | { place: string; link?: undefined }

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const OPENED = /^(https?|mailto|tel):/i

/**
 * Where a hyperlink to `to` leads, the link as the app takes it (`link.open`);
 * nothing for an address that Rocky does not open.
 */
export function leadsTo(to: string): Destination | undefined {
  if (to.startsWith("#")) return { place: to.slice(1) }
  if (SCHEME.test(to)) return OPENED.test(to) ? { link: to } : undefined
  const hash = to.indexOf("#")
  const path = unescaped((hash < 0 ? to : to.slice(0, hash)).replaceAll("\\", "/"))
  const heading = hash < 0 ? "" : `#${encodeURIComponent(to.slice(hash + 1))}`
  // Without this it would be a name to find anywhere in the vault.
  const from = /^(\.{0,2}\/)/.test(path) ? "" : "./"
  return { link: from + encodeURI(path) + heading }
}

const WIKILINK = /^\s*\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]\s*$/
const ADDRESS = /^\s*((https?:\/\/|mailto:)\S+)\s*$/i

/** Whether the text of a `.csv` cell is a link because it is an address. */
export const addressLink = (text: string) => ADDRESS.test(text)

/** The link that the value of a `.csv` cell is, and the text to show for it. */
export function csvLinkIn(
  value: unknown,
): { link: string; shown: string } | undefined {
  if (typeof value !== "string") return undefined
  const [, target, alias] = WIKILINK.exec(value) ?? []
  if (target !== undefined)
    return { link: value.trim(), shown: alias?.trim() || target }
  const address = ADDRESS.exec(value)?.[1]
  return address ? { link: address, shown: value } : undefined
}

/** The text of a `.csv` cell that had `text`, linked to what the user picked. */
export function wikilinkTo(
  { target, heading }: RockyPickedLink,
  text: string,
): string {
  const [, linked, alias = ""] = WIKILINK.exec(text) ?? []
  // Brackets would end the link.
  const shown = (linked === undefined ? text : alias)
    .trim()
    .replaceAll("[", "(")
    .replaceAll("]", ")")
  const to = heading ? `${target}#${heading}` : target
  return shown && shown !== to ? `[[${to}|${shown}]]` : `[[${to}]]`
}

/** The text a `.csv` cell keeps when its link is removed. */
export const withoutLink = (text: string) => csvLinkIn(text)?.shown ?? text

/**
 * What the text of a cell is without the `[[` that was just typed in it, if
 * that is what made `before` into `now`. In a formula it is part of a name.
 */
export function typedBrackets(before: string, now: string): string | undefined {
  if (now.startsWith("=")) return undefined
  for (let at = now.indexOf("[["); at >= 0; at = now.indexOf("[[", at + 1)) {
    const [start, end] = [now.slice(0, at), now.slice(at + 2)]
    if (before === `${start}[${end}` || before === start + end)
      return start + end
  }
  return undefined
}
