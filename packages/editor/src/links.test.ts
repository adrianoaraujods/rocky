/**
 * The link preview's excerpt: the text a chip's hover tooltip shows.
 */
import { describe, expect, it } from "vitest"

import { previewExcerpt } from "./links.ts"

describe("previewExcerpt", () => {
  it("says so when the target was not found", () => {
    expect(previewExcerpt(null)).toBe("Note not found")
  })

  it("trims lines, drops empties and joins a short text", () => {
    expect(previewExcerpt("  first line  \n\n  second line\n")).toBe(
      "first line\nsecond line",
    )
  })

  it("is empty for empty text", () => {
    expect(previewExcerpt("")).toBe("")
    expect(previewExcerpt("\n\n")).toBe("")
  })

  it("truncates to maxLines with an ellipsis", () => {
    const text = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    )
    expect(previewExcerpt(text, 3)).toBe("line 1\nline 2\nline 3…")
  })

  it("keeps a text of exactly maxLines whole", () => {
    const text = "a\nb\nc"
    expect(previewExcerpt(text, 3)).toBe("a\nb\nc")
  })

  it("defaults to eight lines", () => {
    const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join(
      "\n",
    )
    expect(previewExcerpt(text)).toBe(
      "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8…",
    )
  })

  it("ignores empty lines when counting", () => {
    const text = "a\n\n\n\nb\n\nc\n\nd\n\ne"
    expect(previewExcerpt(text, 2)).toBe("a\nb…")
  })
})
