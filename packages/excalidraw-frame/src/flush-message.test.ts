import { describe, expect, it, vi } from "vitest"
import {
  announceFlushable,
  handleFlushMessage,
  savesReporter,
} from "./flush-message.ts"

describe("host flush requests", () => {
  it("validates the sender and correlates acknowledgments after completion", async () => {
    const parent = {
      postMessage: vi.fn<Window["postMessage"]>(),
    } as unknown as Window
    let finish!: () => void
    const flush = vi.fn<() => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const data = { rocky: 1, event: "drawing.flush", requestId: "42" }
    handleFlushMessage({ source: null, data } as MessageEvent, parent, flush)
    handleFlushMessage(
      { source: parent, data: { ...data, requestId: 3 } } as MessageEvent,
      parent,
      flush,
    )
    expect(flush).not.toHaveBeenCalled()
    handleFlushMessage({ source: parent, data } as MessageEvent, parent, flush)
    expect(parent.postMessage).not.toHaveBeenCalled()
    finish()
    await Promise.resolve()
    expect(parent.postMessage).toHaveBeenCalledWith(
      { rocky: 1, event: "drawing.flushed", requestId: "42" },
      "*",
    )
  })

  it("acknowledges failures", async () => {
    const parent = {
      postMessage: vi.fn<Window["postMessage"]>(),
    } as unknown as Window
    handleFlushMessage(
      {
        source: parent,
        data: { rocky: 1, event: "drawing.flush", requestId: "x" },
      } as MessageEvent,
      parent,
      () => Promise.reject(new Error("disk full")),
    )
    await Promise.resolve()
    expect(parent.postMessage).toHaveBeenCalledWith(
      {
        rocky: 1,
        event: "drawing.flushed",
        requestId: "x",
        error: "disk full",
      },
      "*",
    )
  })
})

describe("announcing flush support", () => {
  it("tells the host the page saves on request", () => {
    const parent = {
      postMessage: vi.fn<Window["postMessage"]>(),
    } as unknown as Window
    announceFlushable(parent)
    expect(parent.postMessage).toHaveBeenCalledWith(
      { rocky: 1, event: "drawing.flushable" },
      "*",
    )
  })
})

describe("the page's saves", () => {
  it("are told to the host as they change", () => {
    const postMessage = vi.fn<Window["postMessage"]>()
    const report = savesReporter({ postMessage } as unknown as Window)
    report({ unsaved: false })
    report({ unsaved: true })
    report({ unsaved: true })
    report({ unsaved: true, edited: true })
    report({ error: "disk full" })
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual([
      { rocky: 1, event: "drawing.saves", unsaved: true },
      { rocky: 1, event: "drawing.saves", unsaved: true, edited: true },
      {
        rocky: 1,
        event: "drawing.saves",
        unsaved: true,
        edited: true,
        error: "disk full",
      },
    ])
  })
})
