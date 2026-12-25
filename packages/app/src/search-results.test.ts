import { Text } from "@codemirror/state"
import { describe, expect, it } from "vitest"

import { excerpt, matchIn, searchView } from "./search-results.ts"

const parts = (text: string, query: string) =>
  excerpt(text, query).map(({ text: part, match }) => (match ? [part] : part))

const line = (context: string, number = 1) => ({ line: number, context })
const answer = {
  query: "mile",
  results: [
    { path: "A.typ", matches: [line("A Milestone"), line("a mile", 2)] },
    { path: "B.typ", matches: [line("miles away")] },
  ],
}

describe("searchView", () => {
  it("asks for a query, then waits for the first answer", () => {
    expect(searchView("  ", answer)).toEqual({ state: "idle" })
    expect(searchView("mile", undefined)).toEqual({ state: "searching" })
  })

  it("narrows an answer to a longer query at once, and it is complete", () => {
    expect(searchView("milesTone", answer)).toEqual({
      state: "results",
      results: [{ path: "A.typ", matches: [line("A Milestone")] }],
      partial: false,
    })
    expect(searchView("milestones", answer)).toEqual({ state: "none" })
  })

  it("keeps an answer to a longer query while the shorter one is searched", () => {
    expect(searchView("mil", answer)).toEqual({
      state: "results",
      results: answer.results,
      partial: true,
    })
  })

  it("never shows results that do not match the query", () => {
    expect(searchView("garden", answer)).toEqual({ state: "searching" })
  })

  it("shows a failure only for the query that failed", () => {
    const failed = { query: "mile", error: "disk" }
    expect(searchView("mile", failed)).toEqual({
      state: "error",
      error: "disk",
    })
    expect(searchView("miles", failed)).toEqual({ state: "searching" })
  })
})

describe("excerpt", () => {
  it("marks every match, whatever its case", () => {
    expect(parts("A Mile is a mile.", " MILE ")).toEqual([
      "A ",
      ["Mile"],
      " is a ",
      ["mile"],
      ".",
    ])
  })

  it("drops indentation and the start of a line whose match is far in", () => {
    expect(parts("    mile", "mile")).toEqual([["mile"]])
    const shown = parts(`${"word ".repeat(30)}mile end`, "mile")
    expect(shown[0]).toBe("…")
    expect(shown[1]).toMatch(/^word .*word $/)
    expect(shown.slice(2)).toEqual([["mile"], " end"])
  })

  it("cuts a very long line at its end", () => {
    const shown = parts(`mile ${"x".repeat(5000)}`, "mile")
    expect(shown.at(-1)).toBe("…")
    expect(shown.flat().join("").length).toBeLessThan(400)
  })

  it("marks the right letters after one whose lower case is longer", () => {
    expect(parts("İİ mile", "mile")).toEqual(["İİ ", ["mile"]])
  })
})

describe("matchIn", () => {
  const doc = Text.of(["A mile", "İ two MILES", "nothing", "last"])
  const found = (number: number, query: string) => {
    const { from, to } = matchIn(doc, { line: number, query })
    return doc.sliceString(from, to)
  }

  it("finds the match on its line, whatever its case", () => {
    expect(found(1, "mile")).toBe("mile")
    expect(found(2, "mile")).toBe("MILE")
  })

  it("marks a word that ends in a capital sigma", () => {
    expect(parts("η ΟΔΟΣ", "ΟΔΟΣ")).toEqual(["η ", ["ΟΔΟΣ"]])
  })

  it("goes to the nearest match when the note changed since", () => {
    expect(found(3, "mile")).toBe("MILE")
    expect(found(90, "mile")).toBe("MILE")
  })

  it("goes to the line when the match is gone", () => {
    expect(matchIn(doc, { line: 3, query: "gone" })).toEqual({
      from: doc.line(3).from,
      to: doc.line(3).from,
    })
  })
})
