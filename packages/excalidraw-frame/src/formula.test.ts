import { describe, expect, it } from "vitest"

import {
  type FormulaPicture,
  formulaOf,
  withArrowEnds,
  withFormula,
  withFormulaData,
} from "./formula.ts"

const svg = (viewBox: string) =>
  `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"></svg>`)}`

const wide: FormulaPicture = {
  source: "a+b",
  language: "latex",
  dataURL: svg("0 0 60 10"),
  width: 60,
  height: 10,
}

const element = {
  type: "image",
  x: 100,
  y: 50,
  width: 40,
  height: 40,
  angle: 0,
  link: "[[Ideas]]",
  customData: withFormulaData({ other: 1, rocky: { more: 2 } }, wide),
}

const having = (formula: unknown, type = "image") =>
  formulaOf({ type, customData: { rocky: { formula } } })

describe("the formula kept with an element", () => {
  it("is its source and language, beside what else is there", () => {
    expect(element.customData).toEqual({
      other: 1,
      rocky: { more: 2, formula: { language: "latex", source: "a+b" } },
    })
    expect(formulaOf(element)).toEqual({ language: "latex", source: "a+b" })
  })

  it("is none when Rocky cannot edit it", () => {
    expect(formulaOf({ type: "image" })).toBeUndefined()
    expect(formulaOf({ type: "image", customData: null })).toBeUndefined()
    expect(having("x")).toBeUndefined()
    expect(having({ language: "latex", source: 1 })).toBeUndefined()
    expect(having({ language: "typst", source: "x" })).toBeUndefined()
    expect(having({ language: "latex", source: "x" }, "text")).toBeUndefined()
  })
})

describe("a formula drawn again", () => {
  it("keeps its corner, its scale and what else it has", () => {
    // Drawn at twice its size.
    const next = withFormula(element, wide, svg("0 0 20 20"))
    expect(next).toEqual({
      ...element,
      width: 120,
      height: 20,
      crop: null,
    })
  })

  it("keeps the scale of one that does not fill its element", () => {
    // As in a drawing from Obsidian, whose pictures have another shape.
    const next = withFormula(element, wide, svg("-1 -1.5 40 10"))
    expect([next.width, next.height]).toEqual([60, 10])
  })

  it("shows whole, at its scale, when only a part of it did", () => {
    const crop = {
      x: 0,
      y: 0,
      width: 10,
      height: 20,
      naturalWidth: 20,
      naturalHeight: 20,
    }
    const next = withFormula(
      { ...element, width: 20, crop },
      wide,
      svg("0 0 20 20"),
    )
    expect(next).toMatchObject({ width: 120, height: 20, crop: null })
  })

  it("keeps its height when the old picture is not there", () => {
    const next = withFormula(element, wide, undefined)
    expect([next.width, next.height]).toEqual([240, 40])
  })

  it("keeps the corner where it is seen when it is turned", () => {
    // Upside down: the first corner is at the bottom right.
    const next = withFormula(
      { ...element, angle: Math.PI },
      wide,
      svg("0 0 20 20"),
    )
    expect(next.x + next.width).toBeCloseTo(140)
    expect(next.y + next.height).toBeCloseTo(90)
    // A quarter turn: it is at the top right, at (140, 50).
    const turned = withFormula(
      { ...element, angle: Math.PI / 2 },
      wide,
      svg("0 0 20 20"),
    )
    expect(turned.x + turned.width / 2 + turned.height / 2).toBeCloseTo(140)
    expect(turned.y + turned.height / 2 - turned.width / 2).toBeCloseTo(50)
  })
})

it("arrows at a formula stay as far from it as they were", () => {
  const from = { x: 0, y: 0, width: 20, height: 20, angle: 0 }
  const to = { ...from, width: 120, height: 40 }
  const arrow = {
    x: 200,
    y: 10,
    width: 175,
    height: 0,
    // To 5 off the middle of the right edge.
    points: [
      [0, 0],
      [-175, 0],
    ] as [number, number][],
    startBinding: null,
    endBinding: { elementId: "f" },
  }
  expect(withArrowEnds(arrow, "f", from, to)).toEqual({
    ...arrow,
    width: 75,
    height: 10,
    points: [
      [0, 0],
      [-75, 10],
    ],
  })
  // From below, a quarter along the formula.
  const up = {
    ...arrow,
    x: 5,
    y: 25,
    startBinding: { elementId: "f" },
    endBinding: { elementId: "other" },
    points: [
      [0, 0],
      [0, 100],
    ] as [number, number][],
  }
  const moved = withArrowEnds(up, "f", from, to)
  expect([moved.x, moved.y]).toEqual([30, 45])
  expect(moved.points).toEqual([
    [0, 0],
    [-25, 80],
  ])
})
