import { changed, type Edit, moved, type Range } from "./marks.ts"

/** The text and the selection of `a ⟦b⟧ c`, or of `a ¦b` for a cursor. */
export function selected(source: string): { text: string; selection: Range } {
  const from = source.search(/[⟦¦]/)
  const end = source.indexOf("⟧")
  return {
    text: source.replace(/[⟦⟧¦]/g, ""),
    selection: { from, to: end < 0 ? from : end - 1 },
  }
}

/** The text after `edit`, with the selection marked in it. */
export function shown(
  text: string,
  selection: Range,
  { changes, cursor }: Edit,
): string {
  const after = changed(text, changes)
  if (cursor !== undefined || selection.from === selection.to) {
    const at = cursor ?? moved(selection.from, changes, 1)
    return `${after.slice(0, at)}¦${after.slice(at)}`
  }
  const from = moved(selection.from, changes, 1)
  const to = moved(selection.to, changes, -1)
  return `${after.slice(0, from)}⟦${after.slice(from, to)}⟧${after.slice(to)}`
}
