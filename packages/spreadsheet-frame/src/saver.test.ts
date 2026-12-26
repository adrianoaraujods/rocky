import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createSaver, saveUntilNothingLeft } from "./saver.ts"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

type Doc = { text: string }
const key = (doc: Doc) => doc.text

describe("the saver", () => {
  it("takes the first document as the file as loaded and never writes it", async () => {
    const write = vi.fn<(doc: Doc) => Promise<void>>(async () => {})
    const saver = createSaver({ key, write, delayMs: 300 })
    saver.change({ text: "loaded" })
    await vi.advanceTimersByTimeAsync(1000)
    expect(write).not.toHaveBeenCalled()
  })

  it("saves the last document once changes stop for the delay", async () => {
    const write = vi.fn<(doc: Doc) => Promise<void>>(async () => {})
    const saver = createSaver({ key, write, delayMs: 300 })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    await vi.advanceTimersByTimeAsync(200)
    saver.change({ text: "two" })
    await vi.advanceTimersByTimeAsync(200)
    expect(write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)
    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith({ text: "two" })
  })

  it("skips a change that leaves the document as it was saved", async () => {
    const write = vi.fn<(doc: Doc) => Promise<void>>(async () => {})
    const saver = createSaver({ key, write, delayMs: 300 })
    saver.change({ text: "loaded" })
    saver.change({ text: "loaded" })
    await vi.advanceTimersByTimeAsync(300)
    expect(write).not.toHaveBeenCalled()
    saver.change({ text: "one" })
    await vi.advanceTimersByTimeAsync(300)
    saver.change({ text: "one" })
    await vi.advanceTimersByTimeAsync(300)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("flush saves what is waiting without the delay", async () => {
    const write = vi.fn<(doc: Doc) => Promise<void>>(async () => {})
    const saver = createSaver({ key, write, delayMs: 300 })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    await saver.flush()
    expect(write).toHaveBeenCalledWith({ text: "one" })
    await vi.advanceTimersByTimeAsync(1000)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("reports a failed save and tries the same document with the next change", async () => {
    const write = vi
      .fn<(doc: Doc) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const errors: (Error | undefined)[] = []
    const saver = createSaver({
      key,
      write,
      delayMs: 100,
      onError: (error) => errors.push(error),
    })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    await vi.advanceTimersByTimeAsync(100)
    expect(errors.map((error) => error?.message)).toEqual(["disk full"])
    saver.change({ text: "one" })
    await vi.advanceTimersByTimeAsync(100)
    expect(write).toHaveBeenCalledTimes(2)
    expect(errors.at(-1)).toBeUndefined()
  })

  it("tells of an edit from when it is made until it is saved", async () => {
    const write = vi
      .fn<(doc: Doc) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const onUnsaved = vi.fn<(unsaved: boolean) => void>()
    const saver = createSaver({ key, write, delayMs: 100, onUnsaved })
    saver.change({ text: "loaded" })
    saver.change({ text: "loaded" })
    expect(onUnsaved).not.toHaveBeenCalled()
    saver.change({ text: "one" })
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
    const write = vi.fn<(doc: Doc) => Promise<void>>(async (doc) => {
      if (doc.text === "one") await slow
      order.push(doc.text)
    })
    const saver = createSaver({ key, write, delayMs: 100 })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    await vi.advanceTimersByTimeAsync(100)
    saver.change({ text: "two" })
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual([])
    finish?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(["one", "two"])
  })

  it("fails a flush that cannot save, and keeps the document for the next one", async () => {
    const write = vi
      .fn<(doc: Doc) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined)
    const errors: (string | undefined)[] = []
    const saver = createSaver({
      key,
      write,
      delayMs: 300,
      onError: (error) => errors.push(error?.message),
    })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    await expect(saver.flush()).rejects.toThrow("disk full")
    await saver.flush()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write).toHaveBeenLastCalledWith({ text: "one" })
    expect(errors).toEqual(["disk full", undefined])
  })

  it("flush waits for the save under way and what came after it", async () => {
    const finish: (() => void)[] = []
    const write = vi.fn<(doc: Doc) => Promise<void>>(
      () => new Promise<void>((resolve) => finish.push(resolve)),
    )
    const saver = createSaver({ key, write, delayMs: 300 })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    void saver.flush()
    saver.change({ text: "two" })
    let done = false
    const second = saver.flush().then(() => {
      done = true
    })
    finish[0]?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    finish[1]?.()
    await second
    expect(write.mock.calls.map(([doc]) => doc.text)).toEqual(["one", "two"])
  })

  it("writes a document changed back while the change was being saved", async () => {
    let finish: (() => void) | undefined
    const write = vi.fn<(doc: Doc) => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const saver = createSaver({ key, write, delayMs: 300 })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    void saver.flush()
    saver.change({ text: "loaded" })
    const flushed = saver.flush()
    finish?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(write).toHaveBeenLastCalledWith({ text: "loaded" })
    finish?.()
    await flushed
  })

  it("saves a newer document although the one before it could not be", async () => {
    let fail: (() => void) | undefined
    const write = vi
      .fn<(doc: Doc) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = () => reject(new Error("busy"))
          }),
      )
      .mockResolvedValue(undefined)
    const saver = createSaver({ key, write, delayMs: 300 })
    saver.change({ text: "loaded" })
    saver.change({ text: "one" })
    await vi.advanceTimersByTimeAsync(300)
    saver.change({ text: "two" })
    await vi.advanceTimersByTimeAsync(300)
    fail?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(write).toHaveBeenLastCalledWith({ text: "two" })
  })
})

describe("saving before the page goes away", () => {
  it("saves again what is typed during the save", async () => {
    const typed = ["one", "two"]
    const saved: string[] = []
    await saveUntilNothingLeft({
      async save() {
        saved.push(typed.shift() ?? "")
      },
      isEdited: () => typed.length > 0,
    })
    expect(saved).toEqual(["one", "two"])
  })

  it("stops at a save that fails", async () => {
    const save = vi.fn<() => Promise<void>>(async () => {
      throw new Error("disk full")
    })
    const saving = saveUntilNothingLeft({
      save,
      isEdited: () => true,
    })
    await expect(saving).rejects.toThrow("disk full")
    expect(save).toHaveBeenCalledOnce()
  })
})
