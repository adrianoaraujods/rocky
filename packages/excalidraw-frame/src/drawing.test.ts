import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createSaver, parseDrawing } from "./drawing.ts"

describe("parseDrawing", () => {
  it("reads nothing from an empty file, a new drawing", () => {
    expect(parseDrawing("")).toBeUndefined()
    expect(parseDrawing("  \n")).toBeUndefined()
  })

  it("reads the elements, state and files of an Excalidraw file", () => {
    const scene = parseDrawing(
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        elements: [{ id: "a", type: "rectangle" }],
        appState: { viewBackgroundColor: "#fff" },
        files: {},
      }),
    )
    expect(scene).toEqual({
      elements: [{ id: "a", type: "rectangle" }],
      appState: { viewBackgroundColor: "#fff" },
      files: {},
    })
  })

  it("refuses what is not an Excalidraw file, so it is never overwritten", () => {
    expect(() => parseDrawing("not json")).toThrow(/not JSON/)
    expect(() => parseDrawing('{"hello": 1}')).toThrow(/not an Excalidraw/)
    expect(() => parseDrawing("[]")).toThrow(/not an Excalidraw/)
  })
})

describe("createSaver", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("does not save the drawing as loaded", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const saver = createSaver({ write, delayMs: 300 })
    saver.change(() => "loaded")
    await vi.advanceTimersByTimeAsync(1000)
    expect(write).not.toHaveBeenCalled()
  })

  it("saves the last text once changes stop for the delay", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const saver = createSaver({ write, delayMs: 300 })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(200)
    saver.change(() => "two")
    await vi.advanceTimersByTimeAsync(200)
    expect(write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)
    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith("two")
  })

  it("skips a change that returns to what was saved", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const saver = createSaver({ write, delayMs: 300 })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(300)
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(300)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("flush saves what is waiting without the delay", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const saver = createSaver({ write, delayMs: 300 })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await saver.flush()
    expect(write).toHaveBeenCalledWith("one")
    await vi.advanceTimersByTimeAsync(1000)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("reports a failed save and tries the same text with the next change", async () => {
    const write = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const errors: (Error | undefined)[] = []
    const saver = createSaver({
      write,
      delayMs: 100,
      onError: (error) => errors.push(error),
    })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(100)
    expect(errors.map((error) => error?.message)).toEqual(["disk full"])
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(100)
    expect(write).toHaveBeenCalledTimes(2)
    expect(errors.at(-1)).toBeUndefined()
  })

  it("has no failure left once the change is undone", async () => {
    const write = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValue(new Error("disk full"))
    const errors: (Error | undefined)[] = []
    const saver = createSaver({
      write,
      delayMs: 100,
      onError: (error) => errors.push(error),
    })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(100)
    expect(errors.at(-1)?.message).toBe("disk full")
    saver.change(() => "loaded")
    await vi.advanceTimersByTimeAsync(100)
    expect(errors.at(-1)).toBeUndefined()
    expect(write).toHaveBeenCalledOnce()
  })

  it("tells of an edit from when it is made until it is saved", async () => {
    const write = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const onUnsaved = vi.fn<(unsaved: boolean) => void>()
    const saver = createSaver({ write, delayMs: 100, onUnsaved })
    saver.change(() => "loaded")
    expect(onUnsaved).not.toHaveBeenCalled()
    saver.change(() => "one")
    expect(onUnsaved).toHaveBeenLastCalledWith(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(onUnsaved).not.toHaveBeenCalledWith(false)
    await saver.flush()
    expect(onUnsaved).toHaveBeenLastCalledWith(false)
  })

  it("never lets an older save land after a newer one", async () => {
    const order: string[] = []
    let finish: (() => void) | undefined
    const slow = new Promise<void>((resolve) => {
      finish = resolve
    })
    const write = vi.fn<(text: string) => Promise<void>>(async (text) => {
      if (text === "one") await slow
      order.push(text)
    })
    const saver = createSaver({ write, delayMs: 100 })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(100)
    saver.change(() => "two")
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual([])
    finish?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(["one", "two"])
  })

  it("saves a newer edit although the one before it could not be", async () => {
    let fail: (() => void) | undefined
    const write = vi
      .fn<(text: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = () => reject(new Error("busy"))
          }),
      )
      .mockResolvedValue(undefined)
    const onUnsaved = vi.fn<(unsaved: boolean) => void>()
    const saver = createSaver({ write, delayMs: 100, onUnsaved })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(100)
    saver.change(() => "two")
    // Its delay ends while the first save is still under way.
    await vi.advanceTimersByTimeAsync(100)
    fail?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(write).toHaveBeenLastCalledWith("two")
    expect(onUnsaved).toHaveBeenLastCalledWith(false)
  })

  it("has nothing to save after a scroll or a selection", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const onUnsaved = vi.fn<(unsaved: boolean) => void>()
    const saver = createSaver({ write, delayMs: 100, onUnsaved })
    saver.change(() => "loaded", "v1")
    saver.change(() => "loaded", "v1")
    expect(onUnsaved).not.toHaveBeenCalled()
    saver.change(() => "one", "v2")
    await vi.advanceTimersByTimeAsync(100)
    expect(write).toHaveBeenCalledExactlyOnceWith("one")
    onUnsaved.mockClear()
    saver.change(() => "one", "v2")
    expect(onUnsaved).not.toHaveBeenCalled()
  })

  it("tries a failed save again after a scroll or a selection", async () => {
    const write = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const saver = createSaver({ write, delayMs: 100 })
    saver.change(() => "loaded", "v1")
    saver.change(() => "one", "v2")
    await vi.advanceTimersByTimeAsync(100)
    saver.change(() => "one", "v2")
    await vi.advanceTimersByTimeAsync(100)
    expect(write).toHaveBeenCalledTimes(2)
  })

  it("writes the drawing out once for a run of changes", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const saver = createSaver({ write, delayMs: 100 })
    saver.change(() => "loaded")
    const read = vi.fn<() => string>(() => "drawn")
    for (let change = 0; change < 30; change++) saver.change(read)
    await vi.advanceTimersByTimeAsync(100)
    expect(read).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledExactlyOnceWith("drawn")
  })

  it("persists a revert while an earlier save is in flight", async () => {
    let finish!: () => void
    const slow = new Promise<void>((resolve) => {
      finish = resolve
    })
    const write = vi.fn<(text: string) => Promise<void>>(async (text) => {
      if (text === "one") await slow
    })
    const saver = createSaver({ write, delayMs: 100 })
    saver.change(() => "loaded")
    saver.change(() => "one")
    await vi.advanceTimersByTimeAsync(100)
    saver.change(() => "loaded")
    const flushed = saver.flush()
    finish()
    await flushed
    expect(write.mock.calls.map(([text]) => text)).toEqual(["one", "loaded"])
  })
})

describe("a change that is no edit", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it("is not saved by itself, but with the next edit", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const saver = createSaver({ write, delayMs: 100 })
    saver.change(() => "loaded", "1")
    saver.adopt("1", "2")
    saver.change(() => "loaded, new picture", "2")
    await vi.advanceTimersByTimeAsync(200)
    await saver.flush()
    expect(write).not.toHaveBeenCalled()
    saver.change(() => "edited, new picture", "3")
    await vi.advanceTimersByTimeAsync(100)
    expect(write.mock.calls).toEqual([["edited, new picture"]])
  })

  it("does not hide an edit made just before", async () => {
    const write = vi.fn<(text: string) => Promise<void>>(async () => {})
    const saver = createSaver({ write, delayMs: 100 })
    saver.change(() => "loaded", "1")
    // The edit made it "2", which was not told yet.
    saver.adopt("2", "3")
    saver.change(() => "edited, new picture", "3")
    await vi.advanceTimersByTimeAsync(100)
    expect(write.mock.calls).toEqual([["edited, new picture"]])
  })
})

describe("flush coordination", () => {
  it("waits for an in-flight write and a newer pending edit", async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const write = vi.fn<(text: string) => Promise<void>>(async (text) => {
      if (text === "one") await pending
    })
    const saver = createSaver({ write, delayMs: 10000 })
    saver.change(() => "loaded")
    saver.change(() => "one")
    const first = saver.flush()
    saver.change(() => "two")
    let done = false
    const second = saver.flush().then(() => {
      done = true
    })
    await Promise.resolve()
    expect(done).toBe(false)
    finish()
    await Promise.all([first, second])
    expect(write.mock.calls.map(([text]) => text)).toEqual(["one", "two"])
  })

  it("rejects on failure and retries retained edits on the next flush", async () => {
    const write = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const saver = createSaver({ write, delayMs: 10000 })
    saver.change(() => "loaded")
    saver.change(() => "edit")
    await expect(saver.flush()).rejects.toThrow("disk full")
    await saver.flush()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write).toHaveBeenLastCalledWith("edit")
  })
})
