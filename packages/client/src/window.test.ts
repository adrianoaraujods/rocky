import { describe, expect, it, vi } from "vitest"

import { createTauriWindow, type TauriWindow } from "./window.ts"

async function setup() {
  const invoke = vi.fn<(command: string) => Promise<unknown>>(
    async (command) =>
      command === "window_frame"
        ? { current: "hidden", next: "hidden" }
        : undefined,
  )
  const resized = new Set<() => void>()
  const state = { maximized: false }
  const window: TauriWindow = {
    minimize: vi.fn<() => Promise<void>>(async () => {}),
    toggleMaximize: vi.fn<() => Promise<void>>(async () => {}),
    close: vi.fn<() => Promise<void>>(async () => {}),
    isMaximized: async () => state.maximized,
    async onResized(handler: () => void) {
      resized.add(handler)
      return () => void resized.delete(handler)
    },
  }
  const host = await createTauriWindow(invoke as never, window)
  return { host, invoke, state, resized }
}

describe("createTauriWindow", () => {
  it("keeps the window's frame when another is chosen for the next start", async () => {
    const { host, invoke } = await setup()
    await host.chooseFrame("native")
    expect(invoke).toHaveBeenCalledWith("choose_window_frame", {
      frame: "native",
    })
    expect(host.frame).toBe("hidden")
    expect(host.nextFrame).toBe("native")
  })

  it("does not take a choice the shell could not save", async () => {
    const { host, invoke } = await setup()
    invoke.mockRejectedValueOnce("read-only")
    await expect(host.chooseFrame("native")).rejects.toBe("read-only")
    expect(host.nextFrame).toBe("hidden")
  })

  it("tells when the window is maximised, until it is no longer watched", async () => {
    const { host, state, resized } = await setup()
    const seen: boolean[] = []
    const stop = host.watchMaximized((maximized) => seen.push(maximized))
    await vi.waitFor(() => expect(seen).toEqual([false]))
    state.maximized = true
    for (const report of resized) report()
    await vi.waitFor(() => expect(seen).toEqual([false, true]))
    stop()
    await vi.waitFor(() => expect(resized.size).toBe(0))
  })
})
