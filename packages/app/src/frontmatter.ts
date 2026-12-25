import { frontmatterLength as closedLength } from "codemirror-obsidian-md/editor"

/** A line that Markdown reads as a heading with text, by `rocky-core`'s rule. */
const HEADING = /^ {0,3}#{1,6}[ \t]+(?![#\s]*$)/

/**
 * Whether the lines between two `---` hold nothing but YAML comments, one of
 * which is a heading in Markdown. They are then the note's own text between two
 * rules (ADR-0031), as `is_headings` in `rocky-core` has it.
 */
export function areHeadings(lines: readonly string[]): boolean {
  return (
    lines.every((line) => /^\s*(?:#|$)/.test(line)) &&
    lines.some((line) => HEADING.test(line))
  )
}

/** The length of a note's frontmatter with its closing line, or 0. */
export function frontmatterLength(text: string): number {
  const length = closedLength(text)
  const lines = text.slice(0, length).trimEnd().split("\n").slice(1, -1)
  return areHeadings(lines) ? 0 : length
}
