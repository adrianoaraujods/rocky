import cases from "../../../crates/rocky-core/tests/support/frontmatter.json"
import { expect, it } from "vitest"

import { frontmatterLength } from "./frontmatter.ts"
import { parseMarkdownPreview } from "./markdown-parse.ts"

/** The vault core reads the same cases, for properties and headings. */
it.each(cases as [string, number][])(
  "the frontmatter of %j is what the vault core reads",
  (text, length) => {
    expect(frontmatterLength(text)).toBe(length)
  },
)

it("reads a heading between two rules as one", () => {
  const types = parseMarkdownPreview("---\n# Title\n---\nBody\n").map(
    ({ type }) => type,
  )
  expect(types).toEqual([
    "thematicBreak",
    "heading",
    "text",
    "thematicBreak",
    "paragraph",
    "text",
  ])
})
