import { describe, expect, it } from "vitest"

import { currentHeading, headingDepths, headingLevel } from "./headings.ts"

describe("headings", () => {
  it("reads a heading's level from its Typst or Markdown marker", () => {
    const text = "= Top\n\n=== Deep\n\n## Two\n\nSetext\n---\n"
    expect(headingLevel(text, 0)).toBe(1)
    expect(headingLevel(text, text.indexOf("==="))).toBe(3)
    expect(headingLevel(text, text.indexOf("##"))).toBe(2)
    expect(headingLevel(text, text.indexOf("Setext"))).toBe(1)
    expect(headingLevel(text, 9999)).toBe(1)
  })

  it("nests headings without gaps for skipped or missing levels", () => {
    expect(headingDepths([1, 2, 3, 2, 1])).toEqual([0, 1, 2, 1, 0])
    expect(headingDepths([2, 4, 4, 3, 1])).toEqual([0, 1, 1, 1, 0])
  })

  it("finds the heading the caret is under", () => {
    const headings = [5, 20].map((offset) => ({
      text: "H",
      offset,
      label: null,
    }))
    expect(currentHeading(headings, 4)).toBe(-1)
    expect(currentHeading(headings, 5)).toBe(0)
    expect(currentHeading(headings, 19)).toBe(0)
    expect(currentHeading(headings, 500)).toBe(1)
    expect(currentHeading(headings, undefined)).toBe(-1)
  })
})
