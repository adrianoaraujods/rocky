// The shape of a note's headings, for the Outline tool.

import type { Heading } from "@rocky/client"

/**
 * How deep the heading at `offset` in a note's `text` is, from its marker
 * (`==` in Typst, `##` in Markdown): 1 at the top, and for a heading written
 * another way.
 */
export function headingLevel(text: string, offset: number): number {
  const marker = /^ {0,3}(=+|#+)[ \t]/.exec(text.slice(offset, offset + 16))
  return marker ? marker[1].length : 1
}

/**
 * How far each heading is indented. A heading sits one step inside the
 * nearest one above it with a smaller level, so a note that starts at `==`
 * or skips a level leaves no gap.
 */
export function headingDepths(levels: readonly number[]): number[] {
  const open: number[] = []
  return levels.map((level) => {
    while (open.length > 0 && (open.at(-1) ?? 0) >= level) open.pop()
    open.push(level)
    return open.length - 1
  })
}

/** The index of the heading `caret` is under, -1 above the first one. */
export function currentHeading(
  headings: readonly Pick<Heading, "offset">[],
  caret: number | undefined,
): number {
  if (caret === undefined) return -1
  return headings.findLastIndex((heading) => heading.offset <= caret)
}
