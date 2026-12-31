import { expect, it } from "vitest"

import { rank } from "./rank.ts"

it("puts missing accents before other mistakes, and those before splits", () => {
  expect(
    rank("ate", [
      ["a te", "ato", "até"],
      ["ate one", "ante"],
    ]),
  ).toEqual(["até", "ato", "ante", "a te", "ate one"])
})

it("knows letters swapped or doubled for one mistake", () => {
  expect(rank("wrod", [["rod", "wood", "word"]])[0]).toBe("word")
  expect(rank("comming", [["coming", "combing"]])[0]).toBe("coming")
})

it("gives five, and each once", () => {
  const list = ["aa", "ab", "ac", "ad", "ae", "af"]
  expect(rank("a", [list, list])).toEqual(["aa", "ab", "ac", "ad", "ae"])
})
