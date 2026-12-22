import { cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { scrollToShow, useAppHeight } from "./use-app-height.ts"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("keeping the caret in view", () => {
  const view = { top: 100, bottom: 400 }
  it("scrolls only as far as it needs to", () => {
    expect(scrollToShow({ top: 200, bottom: 220 }, view)).toBe(0)
    expect(scrollToShow({ top: 480, bottom: 500 }, view)).toBe(124)
    expect(scrollToShow({ top: 60, bottom: 80 }, view)).toBe(-64)
  })
  it("keeps the top of a block taller than the view", () => {
    expect(scrollToShow({ top: 150, bottom: 900 }, view)).toBe(50)
  })
})

const height = () =>
  document.documentElement.style.getPropertyValue("--app-height")

function Probe() {
  useAppHeight()
  return null
}

it("follows a keyboard that covers the page, but not a pinch", () => {
  const view = Object.assign(new EventTarget(), {
    height: window.innerHeight,
    scale: 1,
    offsetTop: 0,
  })
  vi.stubGlobal("visualViewport", view)
  render(<Probe />)
  const resize = (change: Partial<typeof view>) => {
    Object.assign(view, change)
    view.dispatchEvent(new Event("resize"))
  }
  resize({ height: 400, scale: 2 })
  expect(height()).toBe("")
  resize({ height: 400, scale: 1 })
  expect(height()).toBe("400px")
  resize({ height: window.innerHeight })
  expect(height()).toBe("")
})
