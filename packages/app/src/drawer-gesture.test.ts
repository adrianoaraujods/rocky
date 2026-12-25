import { describe, expect, it } from "vitest"

import {
  drawerTransform,
  inEdgeZone,
  intent,
  settleDuration,
  settlesOpen,
  velocity,
} from "./drawer-gesture.ts"
import type { SidebarEdge } from "./layout.ts"

const PHONE = { width: 400, height: 800 }
const at = (x: number, y: number, time = 0) => ({ x, y, at: time })

describe("where a swipe that opens a drawer starts", () => {
  it.each([
    ["left", at(10, 400), at(60, 400)],
    ["right", at(390, 400), at(340, 400)],
    ["top", at(200, 30), at(200, 90)],
    ["bottom", at(200, 790), at(200, 740)],
  ] as const)("is near the %s edge only", (edge, near, far) => {
    expect(inEdgeZone(edge, near, PHONE)).toBe(true)
    expect(inEdgeZone(edge, far, PHONE)).toBe(false)
  })
})

describe("what a moving finger means", () => {
  const from = at(100, 100)
  it("waits until it has moved", () => {
    expect(intent("left", true, from, at(105, 101, 20))).toBe("wait")
  })
  it.each<[SidebarEdge, number, number]>([
    ["left", 120, 104],
    ["right", 80, 104],
    ["top", 104, 120],
    ["bottom", 104, 80],
  ])("opens the %s drawer away from its edge, closes it back", (edge, x, y) => {
    expect(intent(edge, true, from, at(x, y, 20))).toBe("claim")
    expect(intent(edge, false, from, at(x, y, 20))).toBe("leave")
    expect(intent(edge, false, from, at(200 - x, 200 - y, 20))).toBe("claim")
  })
  it("leaves a scroll across the drawer's axis alone", () => {
    expect(intent("left", true, from, at(110, 130, 20))).toBe("leave")
  })
  it("leaves a long press alone: it drags a tab or selects text", () => {
    expect(intent("left", true, from, at(130, 100, 400))).toBe("leave")
  })
})

describe("where a drawer goes when let go", () => {
  it("follows a flick, even against the distance", () => {
    const flick = [at(0, 0, 0), at(40, 0, 40)]
    expect(velocity("left", flick, 45)).toBe(1)
    expect(velocity("right", flick, 45)).toBe(-1)
    expect(settlesOpen(40, 300, 1)).toBe(true)
    expect(settlesOpen(260, 300, -1)).toBe(false)
  })
  it("goes to the nearer end when slow", () => {
    expect(settlesOpen(160, 300, 0.1)).toBe(true)
    expect(settlesOpen(140, 300, 0.1)).toBe(false)
  })
  it("forgets the speed of a finger that then rests", () => {
    expect(velocity("left", [at(0, 0, 0), at(200, 0, 50)], 400)).toBe(0)
  })
  it("takes as long as the finger would, between 120 and 250ms", () => {
    expect(settleDuration(200, 1)).toBe(200)
    expect(settleDuration(300, 5)).toBe(120)
    expect(settleDuration(300, 0.1)).toBe(250)
    expect(settleDuration(300, 0)).toBe(250)
  })
})

it("slides out towards its own edge", () => {
  expect(drawerTransform("left", 0)).toBe("translate3d(-100%, 0, 0)")
  expect(drawerTransform("right", 0.25)).toBe("translate3d(75%, 0, 0)")
  expect(drawerTransform("top", 0.5)).toBe("translate3d(0, -50%, 0)")
  expect(drawerTransform("bottom", 0)).toBe("translate3d(0, 100%, 0)")
  expect(drawerTransform("bottom", 1)).toBe("none")
})
