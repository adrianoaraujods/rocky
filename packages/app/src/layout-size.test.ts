import { describe, expect, it } from "vitest"

import {
  clampSpan,
  fitted,
  keySize,
  middleMinimum,
  minimumCss,
  minimumPx,
  panelMinimum,
  panelSpan,
  readSize,
  sidebarMinimum,
  sidebarSpan,
  toWeights,
  withPairSize,
} from "./layout-size.ts"

describe("minimum sizes", () => {
  it("are the same for the browser's layout and for a divider", () => {
    const least = sidebarMinimum("left")
    expect(minimumCss(least)).toBe("min(180px, 35%)")
    expect(minimumPx(least, 1200)).toBe(180)
    expect(minimumPx(least, 400)).toBeCloseTo(140)
  })

  it("always leave room for two sidebars and the middle", () => {
    for (const total of [200, 311, 480, 641, 800, 1280, 2560]) {
      const wide =
        minimumPx(sidebarMinimum("left", 4), total) +
        minimumPx(sidebarMinimum("right", 4), total) +
        minimumPx(middleMinimum("x"), total)
      const tall =
        minimumPx(sidebarMinimum("top"), total) +
        minimumPx(sidebarMinimum("bottom"), total) +
        minimumPx(middleMinimum("y"), total)
      expect(wide).toBeLessThanOrEqual(total + 0.001)
      expect(tall).toBeLessThanOrEqual(total + 0.001)
    }
  })

  it("never ask for more than an even share of a zone", () => {
    expect(minimumPx(panelMinimum("x", 4), 400)).toBe(100)
    expect(minimumPx(panelMinimum("x", 2), 1000)).toBe(160)
  })

  it("grow with the panels a sidebar holds side by side", () => {
    expect(sidebarMinimum("left", 2).px).toBe(2 * sidebarMinimum("left").px)
    expect(sidebarMinimum("bottom", 2)).toEqual(sidebarMinimum("bottom"))
  })
})

describe("a sidebar's limits", () => {
  const measured = { size: 300, middle: 700, total: 1000, middleColumns: 1 }

  it("stop at the sidebar's minimum and where the middle gets tight", () => {
    expect(sidebarSpan("left", 1, measured)).toEqual({
      size: 300,
      min: 180,
      max: 760,
    })
  })

  it("keep more room for a middle with several panels", () => {
    const span = sidebarSpan("left", 1, { ...measured, middleColumns: 3 })
    expect(span.max).toBe(400)
  })

  it("never move a divider that is already past a limit", () => {
    const span = sidebarSpan("left", 1, {
      size: 100,
      middle: 200,
      total: 1000,
      middleColumns: 1,
    })
    expect(span).toEqual({ size: 100, min: 100, max: 100 })
    expect(clampSpan(100, span)).toBe(100)
  })
})

describe("panels in a zone", () => {
  it("trade size only with the neighbour across the divider", () => {
    const sizes = [300, 300, 400]
    expect(panelSpan("x", sizes, 0)).toEqual({ size: 300, min: 160, max: 440 })
    expect(withPairSize(sizes, 0, 200)).toEqual([200, 400, 400])
  })

  it("keep both neighbours usable in a small zone", () => {
    expect(panelSpan("x", [100, 100], 0)).toEqual({
      size: 100,
      min: 100,
      max: 100,
    })
  })

  it("weigh an average of 1, so a new panel gets an even share", () => {
    expect(toWeights([200, 400, 600])).toEqual([0.5, 1, 1.5])
    expect(toWeights([0, 0])).toEqual([1, 1])
  })
})

const item = (basis: number, grow: number, shrink: number, min = 0) => ({
  basis,
  grow,
  shrink,
  min,
})

describe("sharing a length as flexbox does", () => {
  it("gives the space left to what grows", () => {
    expect(
      fitted([item(300, 0, 1000), item(240, 1, 1), item(200, 0, 1000)], 1000),
    ).toEqual([300, 500, 200])
  })

  it("shares by weight, and again once one is at its minimum", () => {
    expect(fitted([item(0, 1, 1), item(0, 3, 1)], 400)).toEqual([100, 300])
    expect(
      fitted([item(0, 0.1, 1, 100), item(0, 1, 1), item(0, 1, 1)], 500),
    ).toEqual([100, 200, 200])
  })

  it("takes what does not fit from the sidebars before the middle", () => {
    const [left, middle, right] = fitted(
      [item(400, 0, 1000, 180), item(240, 1, 1, 200), item(400, 0, 1000, 180)],
      840,
    )
    expect(left).toBeCloseTo(300, 0)
    expect(middle).toBeCloseTo(240, 0)
    expect(right).toBe(left)
    expect(left + middle + right).toBeCloseTo(840)
    // Both at their least: the middle gives the rest.
    expect(
      fitted(
        [item(400, 0, 1000, 180), item(240, 1, 1, 90), item(400, 0, 1000, 180)],
        500,
      ),
    ).toEqual([180, 140, 180])
  })
})

describe("keys on a divider", () => {
  const span = { size: 300, min: 180, max: 340 }

  it("move it the way the arrow points, whichever side it sizes", () => {
    expect(keySize("ArrowRight", false, "x", 1, span)).toBe(316)
    expect(keySize("ArrowRight", false, "x", -1, span)).toBe(284)
    expect(keySize("ArrowUp", false, "y", 1, span)).toBe(284)
    expect(keySize("ArrowUp", false, "y", -1, span)).toBe(316)
  })

  it("take larger steps with Shift, inside the limits", () => {
    expect(keySize("ArrowLeft", true, "x", 1, span)).toBe(236)
    expect(keySize("ArrowRight", true, "x", 1, span)).toBe(340)
  })

  it("jump to the limits, and leave other keys alone", () => {
    expect(keySize("Home", false, "x", 1, span)).toBe(180)
    expect(keySize("End", false, "x", 1, span)).toBe(340)
    expect(keySize("ArrowUp", false, "x", 1, span)).toBeUndefined()
    expect(keySize("a", false, "x", 1, span)).toBeUndefined()
  })
})

describe("a saved size", () => {
  it("is read only when a divider could have made it", () => {
    expect(readSize(320, 10_000)).toBe(320)
    for (const bad of [0, -5, Number.NaN, Infinity, 20_000, "320", null]) {
      expect(readSize(bad, 10_000)).toBeUndefined()
    }
  })
})
