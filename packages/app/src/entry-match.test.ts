import { describe, expect, it } from "vitest"

import { matchEntry, type Searchable } from "./entry-match.ts"

/** The labels of the entries that match `query`, best first. */
function ranked(entries: Searchable[], query: string): string[] {
  return entries
    .flatMap((entry) => {
      const match = matchEntry(entry, query)
      return match ? [{ entry, match }] : []
    })
    .toSorted((a, b) => a.match.score - b.match.score)
    .map(({ entry }) => entry.label)
}

/** The parts of `text` the ranges cover. */
function marked(entry: Searchable, query: string) {
  return matchEntry(entry, query)?.label.map(({ start, end }) =>
    entry.label.slice(start, end),
  )
}

describe("matchEntry", () => {
  it("ranks a whole label, then its start, then a word in it, then the inside", () => {
    const entries = ["Explanation", "Work plan", "Planning", "Plan"].map(
      (label) => ({ label }),
    )
    expect(ranked(entries, "plan")).toEqual([
      "Plan",
      "Planning",
      "Work plan",
      "Explanation",
    ])
  })

  it("puts a label match before the same match in a keyword or the detail", () => {
    const entries = [
      { label: "In detail", detail: "Ideas" },
      { label: "By alias", keywords: ["Ideas"] },
      { label: "Ideas" },
    ]
    expect(ranked(entries, "ideas")).toEqual(["Ideas", "By alias", "In detail"])
  })

  it("keeps the given order between equal matches and without a query", () => {
    const entries = [{ label: "Plan b" }, { label: "Plan a" }]
    expect(ranked(entries, "plan")).toEqual(["Plan b", "Plan a"])
    expect(ranked(entries, "  ")).toEqual(["Plan b", "Plan a"])
  })

  it("finds the words of a query in any order, after whole-phrase matches", () => {
    const entries = [
      { label: "Toggle left sidebar" },
      { label: "Sidebar toggle" },
    ]
    expect(ranked(entries, "sidebar toggle")).toEqual([
      "Sidebar toggle",
      "Toggle left sidebar",
    ])
    expect(matchEntry(entries[0], "sidebar right")).toBeUndefined()
  })

  it("says which characters matched, preferring the start of a word", () => {
    expect(marked({ label: "Replan the plan" }, "PLAN")).toEqual(["plan"])
    expect(matchEntry({ label: "Replan the plan" }, "plan")?.label).toEqual([
      { start: 11, end: 15 },
    ])
    expect(marked({ label: "Toggle left sidebar" }, "side tog")).toEqual([
      "Tog",
      "side",
    ])
  })

  it("names the keyword only when nothing on show explains the match", () => {
    const entry = { label: "New note", keywords: ["create"], detail: "Notes" }
    expect(matchEntry(entry, "crea")?.keyword).toBe("create")
    expect(matchEntry(entry, "note")?.keyword).toBeUndefined()
  })

  it("matches without marks when lower-casing moves the letters", () => {
    expect(matchEntry({ label: "İstanbul" }, "stan")?.label).toEqual([])
  })
})
