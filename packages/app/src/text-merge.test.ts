import { describe, expect, it } from "vitest"

import { mergedText } from "./text-merge.ts"

const merge = (base: string, ours: string, theirs: string) =>
  mergedText(base, ours, theirs, "links")

describe("a change to a file under edits not saved yet", () => {
  const base = "Intro\nSee [[Ideas]] and [[Ideas#One]], twice\nEnd\n"
  const theirs = base.replaceAll("Ideas", "My thoughts")

  it.each([
    ["no edits", base, theirs],
    ["edits elsewhere", `Top\n${base}Last`, `Top\n${theirs}Last`],
    [
      "edits around and between links on their line",
      "Intro\nNow see [[Ideas]] or also [[Ideas#One]], thrice\nEnd\n",
      "Intro\nNow see [[My thoughts]] or also [[My thoughts#One]], thrice\nEnd\n",
    ],
    [
      "edits right beside a link",
      base.replace("[[Ideas]]", "*[[Ideas]]*"),
      theirs.replace("[[My thoughts]]", "*[[My thoughts]]*"),
    ],
    [
      "a line removed",
      base.replace("Intro\n", ""),
      theirs.replace("Intro\n", ""),
    ],
    [
      "a link removed",
      base.replace("[[Ideas]] and ", ""),
      theirs.replace("[[My thoughts]] and ", ""),
    ],
    [
      "a link pointed elsewhere",
      base.replace("[[Ideas]]", "[[Plan]]"),
      theirs.replace("[[My thoughts]]", "[[Plan]]"),
    ],
    ["everything removed", "", ""],
  ])("is taken with %s", (_name, ours, merged) => {
    expect(merge(base, ours, theirs)).toBe(merged)
  })

  it.each([
    ["[[Ideas]] and [[Ideas#One]]", "[[Ideas#One]]", "[[Work/Ideas#One]]"],
    ["[[Ideas]]", "[[Plan]]", "[[Plan]]"],
    ["[[Ideas]]", "[[Ideas]]s", "[[Work/Ideas]]s"],
    ["[a](Ideas.md) b", "[aa](Ideas.md) bb", "[aa](Work/Ideas.md) bb"],
  ])(
    "a folder put before the name in %s edited to %s",
    (before, ours, merged) => {
      const moved = before.replaceAll("Ideas", "Work/Ideas")
      expect(merge(before, ours, moved)).toBe(merged)
    },
  )

  it.each([
    [
      "other words of a line",
      "one two three",
      "one two THREE",
      "ONE two THREE",
    ],
    ["the same word", "one two", "One two", "One two"],
  ])("of edits is taken with edits of %s", (_name, before, ours, merged) => {
    const saved = before.replace("one", "ONE")
    expect(mergedText(before, ours, saved, "edits")).toBe(merged)
  })

  it("takes added and removed lines", () => {
    expect(merge("a\nb\nc\n", "a\nb\nc\nmine\n", "a\nnew\nc\n")).toBe(
      "a\nnew\nc\nmine\n",
    )
    expect(merge("", "", "text")).toBe("text")
  })

  it("agrees with either side when only that one changed", () => {
    // Small texts of few pieces give many ways to line them up.
    const texts = Array.from({ length: 200 }, (_, seed) =>
      Array.from({ length: seed % 9 }, (__, at) =>
        "ab\n ".charAt(((seed * (at + 3) * 7919) % 11) % 4),
      ).join(""),
    )
    for (const [at, before] of texts.entries()) {
      const after = texts[(at * 31 + 7) % texts.length]
      expect(merge(before, before, after)).toBe(after)
      expect(merge(before, after, before)).toBe(after)
    }
  })
})
