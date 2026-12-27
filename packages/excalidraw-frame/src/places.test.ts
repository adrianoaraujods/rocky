import { expect, it } from "vitest"

import { gridPlaces } from "./places.ts"

it("puts one thing with its middle where it was dropped", () => {
  expect(gridPlaces([{ width: 40, height: 20 }], { x: 100, y: 50 })).toEqual([
    { x: 80, y: 40 },
  ])
})

it("puts several around that place, none over another", () => {
  const sizes = [
    { width: 300, height: 20 },
    { width: 20, height: 200 },
    { width: 50, height: 50 },
    { width: 400, height: 5 },
    { width: 10, height: 10 },
  ]
  const boxes = gridPlaces(sizes, { x: 0, y: 0 }).map((place, index) => ({
    ...place,
    ...sizes[index]!,
  }))
  for (const [index, a] of boxes.entries())
    for (const b of boxes.slice(index + 1))
      expect(
        a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y,
      ).toBe(true)
  expect(Math.min(...boxes.map(({ x }) => x))).toBeLessThan(0)
  expect(Math.max(...boxes.map(({ x, width }) => x + width))).toBeGreaterThan(0)
})
