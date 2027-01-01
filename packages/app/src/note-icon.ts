/** What the `icon` property of a note asks for. */
export type NoteIconValue = {
  /** The icon to show, if there is one with this name (see `findIcon`). */
  name?: string
  /** What to show else; without it, the document type's icon. */
  text?: string
}

/** Characters as people see them: a flag or a family is one. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** The first `count` characters of `text`. */
function first(text: string, count: number): string[] {
  const characters: string[] = []
  for (const { segment } of segmenter.segment(text)) {
    if (characters.length === count) break
    characters.push(segment)
  }
  return characters
}

/** Whether `text` is shown as it is, even when an icon has that name. */
function isShortText(text: string): boolean {
  return first(text, 3).length <= 2
}

/** The `icon` property that shows the icon `name`: `x` alone is a text. */
export function valueFor(name: string): string {
  return isShortText(name) ? `lucide:${name}` : name
}

export function isOneCharacter(text: string): boolean {
  return first(text, 2).length === 1
}

/** Reads the `icon` property of a note; undefined when it says nothing. */
export function readNoteIcon(value: string): NoteIconValue | undefined {
  const text = value.trim()
  if (!text) return undefined
  const named = /^lucide:(.*)$/i.exec(text)
  if (named) return { name: named[1].trim() }
  if (isShortText(text)) return { text }
  const words = text.split(/\s+/)
  if (words.length > 1)
    return {
      text: words
        .slice(0, 2)
        .flatMap((word) => first(word, 1))
        .join(""),
    }
  const [initial] = first(text, 1)
  // Only what can be a name has the icons loaded.
  return /^[a-z][a-z\d-]*$/i.test(text)
    ? { name: text, text: initial }
    : { text: initial }
}
