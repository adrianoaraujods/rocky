import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import type { TerminalController } from "./terminal-controller.ts"
import { TerminalTab } from "./terminal-tab.tsx"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("fits the terminal once per frame while its panel is resized, and not to a panel squeezed to nothing", () => {
  vi.useFakeTimers()
  let resize: (width: number, height: number) => void = vi.fn<() => void>()
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = (width, height) =>
          callback(
            [{ contentRect: { width, height } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          )
      }
      observe() {}
      disconnect() {}
    },
  )
  const fit = vi.fn<() => void>()
  const controller: TerminalController = {
    attach() {},
    detach() {},
    fit,
    focus() {},
    setTheme() {},
    dispose() {},
    handOver: async () => undefined,
    takeBack: async () => {},
    arrived: Promise.resolve(),
  }
  render(<TerminalTab controller={controller} active={false} />)

  resize(400, 300)
  resize(410, 300)
  resize(420, 300)
  vi.advanceTimersByTime(20)
  expect(fit).toHaveBeenCalledTimes(1)

  resize(0, 300)
  vi.advanceTimersByTime(20)
  expect(fit).toHaveBeenCalledTimes(1)
})
