import { describe, expect, it, vi } from "vitest"

import { createTauriWindow, type TauriWindow } from "./window.ts"

async function setup() {
  const invoke = vi.fn<(command: string) => Promise<unknown>>(
    async (command) =>
      command === "window_state"
        ? { frame: "hidden", nextFrame: "hidden", zoom: 1.25 }
        : undefined,
  )
  const resized = new Set<() => void>()
  const closing = new Set<Parameters<TauriWindow["onCloseRequested"]>[0]>()
  const state = { maximized: false }
  const window: TauriWindow = {
    minimize: vi.fn<() => Promise<void>>(async () => {}),
    toggleMaximize: vi.fn<() => Promise<void>>(async () => {}),
    destroy: vi.fn<() => Promise<void>>(async () => {}),
    async onCloseRequested(handler) {
      closing.add(handler)
      return () => void closing.delete(handler)
    },
    isMaximized: async () => state.maximized,
    async onResized(handler: () => void) {
      resized.add(handler)
      return () => void resized.delete(handler)
    },
  }
  const zooms: ((event: { payload: unknown }) => void)[] = []
  const host = await createTauriWindow(invoke as never, window, {
    async listen(_event, handler) {
      zooms.push(handler)
      return () => {}
    },
  })
  return {
    rezoom: (payload: number) => zooms.forEach((tell) => tell({ payload })),
    host,
    window,
    invoke,
    state,
    resized,
    closing,
  }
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

  it("has the zoom another window gave the app", async () => {
    const { host, rezoom } = await setup()
    const onChange = vi.fn<(zoom: number) => void>()
    host.watchZoom(onChange)
    rezoom(1.5)
    expect(onChange).toHaveBeenCalledExactlyOnceWith(1.5)
    expect(host.zoom).toBe(1.5)
  })

  it("does not take a choice the shell could not save", async () => {
    const { host, invoke } = await setup()
    invoke.mockRejectedValueOnce("read-only")
    await expect(host.chooseFrame("native")).rejects.toBe("read-only")
    expect(host.nextFrame).toBe("hidden")
  })

  it("starts at the saved zoom, and has another once the shell took it", async () => {
    const { host, invoke } = await setup()
    expect(host.zoom).toBe(1.25)
    await host.setZoom(1.5)
    expect(invoke).toHaveBeenCalledWith("set_zoom", { zoom: 1.5 })
    expect(host.zoom).toBe(1.5)
    invoke.mockRejectedValueOnce("read-only")
    await expect(host.setZoom(2)).rejects.toBe("read-only")
    expect(host.zoom).toBe(1.5)
  })

  it("stays open when asked to close, until the app closes it", async () => {
    const { host, window, closing } = await setup()
    const onAsk = vi.fn<() => void>()
    const stop = host.watchClose(onAsk)
    const preventDefault = vi.fn<() => void>()
    for (const ask of closing) ask({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(onAsk).toHaveBeenCalledOnce()
    expect(window.destroy).not.toHaveBeenCalled()
    await host.close()
    expect(window.destroy).toHaveBeenCalledOnce()
    stop()
    await vi.waitFor(() => expect(closing.size).toBe(0))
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
