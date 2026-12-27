import { expect, it } from "vitest"

import { keptAnswers } from "./kept-answers.ts"

const big = (letter: string) => letter.repeat(30)

it("lets go of the oldest once there are too many, or they take too much", () => {
  const few = keptAnswers<string>({ count: 2 })
  for (const key of ["a", "b", "c"]) few.set(key, key)
  expect(["a", "b", "c"].map(few.get)).toEqual([undefined, "b", "c"])

  const small = keptAnswers<object>({ size: 100 })
  for (const key of ["a", "b", "c", "d"])
    small.set(key, { light: big(key), rows: [[big(key)]] })
  expect(
    ["a", "b", "c", "d"].map((key) => small.get(key) !== undefined),
  ).toEqual([false, false, false, true])
  // Set again, one is the newest, and its old size does not count.
  for (const text of ["x", "y", "z"]) few.set("b", text)
  few.set("d", "d")
  expect(["b", "c", "d"].map(few.get)).toEqual(["z", undefined, "d"])
})

it("keeps the newest even when it is too large by itself", () => {
  const kept = keptAnswers<string>({ size: 10 })
  kept.set("a", big("a"))
  expect(kept.get("a")).toBe(big("a"))
  kept.set("b", "b")
  expect(kept.get("a")).toBeUndefined()
  expect(kept.get("b")).toBe("b")
})

it("counts an answer that came later", () => {
  const kept = keptAnswers<object>({ size: 50 })
  const [one, two] = [{}, {}]
  kept.set("one", one, 0)
  kept.set("two", two, 0)
  kept.resize("one", 30)
  expect(kept.get("one")).toBe(one)
  kept.resize("two", 30)
  expect(kept.get("one")).toBeUndefined()
  expect(kept.get("two")).toBe(two)
})
