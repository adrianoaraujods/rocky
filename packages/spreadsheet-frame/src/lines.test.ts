import { describe, expect, it } from "vitest"

import { lineInFile, lineNow, runsOf, spanInFile, spanNow } from "./lines.ts"

const MAX = 100
const span = (start: number, end: number) => ({ start, end })
const now = (lines: (number | undefined)[], start: number, end: number) => {
  const moved = spanNow(runsOf(lines, 6, MAX), span(start, end), MAX)
  return moved && [moved.start, moved.end]
}

describe("the lines of a file", () => {
  it("are one run while nothing is added or removed", () => {
    expect(runsOf([0, 1, 2, 3, 4, 5], 6, MAX)).toEqual([
      { from: 0, at: 0, length: MAX },
    ])
  })

  it("move with what is added and removed", () => {
    const runs = runsOf([undefined, 0, 1, 4, 5], 6, MAX)
    expect([0, 1, 2, 4, 6, 20].map((line) => lineNow(runs, line))).toEqual([
      1,
      2,
      undefined,
      3,
      5,
      19,
    ])
    expect([0, 3, 19].map((at) => lineInFile(runs, at))).toEqual([
      undefined,
      4,
      20,
    ])
  })

  it.each([
    ["an added line within", [0, 1, undefined, 2, 3, 4, 5], [1, 3], [1, 4]],
    ["an added line before", [undefined, 0, 1, 2, 3, 4, 5], [1, 3], [2, 4]],
    ["an added line after", [0, 1, 2, 3, undefined, 4, 5], [1, 3], [1, 3]],
    ["a removed end", [0, 1, 2, 4, 5], [1, 3], [1, 2]],
    ["a removed start", [0, 2, 3, 4, 5], [1, 3], [1, 2]],
    ["all removed", [0, 4, 5], [1, 3], undefined],
    ["a line moved out", [0, 1, 3, 4, 2, 5], [1, 3], undefined],
    ["a line moved in", [0, 1, 5, 2, 3, 4], [1, 3], undefined],
    ["lines moved within", [0, 2, 1, 3, 4, 5], [1, 3], undefined],
    ["moved whole", [0, 4, 5, 1, 2, 3], [1, 3], [3, 5]],
    ["past what is shown", [undefined, 0, 1, 2, 3, 4, 5], [4, 50], [5, 51]],
    ["to the end", [undefined, 0, 1, 2, 3, 4, 5], [4, 99], [5, 99]],
    ["all lines", [undefined, 0, 1, 2, 3, 4, 5], [0, 99], [0, 99]],
  ] as const)("give a range with %s", (_name, lines, from, to) => {
    expect(now([...lines], from[0], from[1])).toEqual(to)
  })

  it("tell which of the file are in a range now", () => {
    const runs = runsOf([0, 3, undefined, 1, 2, 4, 5], 6, MAX)
    expect(spanInFile(runs, span(1, 3))).toEqual(span(1, 3))
    expect(spanInFile(runs, span(2, 2))).toBeUndefined()
  })
})
