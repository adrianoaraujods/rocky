// Added by Rocky (not from Typbase).
//
// Picking the open notes to re-render after a save (issue #68, ADR-0024).

import { describe, expect, it } from "vitest"

import { openDependents } from "./dependents.ts"

describe("openDependents", () => {
  it("keeps the dependents that are open, in order", () => {
    expect(
      openDependents(["b.typ", "a.typ", "c.typ"], ["a.typ", "b.typ", "c.typ"]),
    ).toEqual(["b.typ", "a.typ", "c.typ"])
  })

  it("drops the dependents that are not open", () => {
    expect(openDependents(["b.typ", "c.typ"], ["a.typ", "c.typ"])).toEqual([
      "c.typ",
    ])
  })

  it("dedupes repeated dependents", () => {
    expect(
      openDependents(["b.typ", "b.typ", "a.typ"], ["a.typ", "b.typ"]),
    ).toEqual(["b.typ", "a.typ"])
  })

  it("returns nothing when no dependent is open", () => {
    expect(openDependents(["b.typ"], ["a.typ"])).toEqual([])
    expect(openDependents([], ["a.typ"])).toEqual([])
  })
})
