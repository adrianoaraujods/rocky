// Added by Rocky (not from Typbase).
//
// Terminals (issue #99) through the Tauri transport: a fake `invoke` and a
// fake channel stand in for the shell and its pseudo-terminals.

import { describe, expect, it, vi } from "vitest"

import { createTauriTerminals, type TerminalEventChannel } from "./tauri.ts"

function setup(openResult: unknown = 7) {
  const channel: TerminalEventChannel = { onmessage: () => {} }
  const invoke = vi.fn<(command: string) => Promise<unknown>>(
    async (command) => (command === "terminal_open" ? openResult : undefined),
  )
  const terminals = createTauriTerminals(invoke as never, () => channel)
  return { channel, invoke, terminals }
}

describe("createTauriTerminals", () => {
  it("opens a terminal in a vault folder at a size, handing over the event channel", async () => {
    const { channel, invoke, terminals } = setup()
    await terminals.open({
      cwd: "Projects",
      cols: 80,
      rows: 24,
      onData: () => {},
      onExit: () => {},
    })
    expect(invoke).toHaveBeenCalledWith("terminal_open", {
      cwd: "Projects",
      cols: 80,
      rows: 24,
      events: channel,
    })
  })

  it("starts in the vault root without a folder", async () => {
    const { invoke, terminals } = setup()
    await terminals.open({
      cols: 10,
      rows: 5,
      onData: () => {},
      onExit: () => {},
    })
    expect(invoke).toHaveBeenCalledWith(
      "terminal_open",
      expect.objectContaining({ cwd: "" }),
    )
  })

  it("passes output bytes and the exit code on", async () => {
    const { channel, terminals } = setup()
    const onData = vi.fn<(bytes: Uint8Array) => void>()
    const onExit = vi.fn<(code: number | null) => void>()
    await terminals.open({ cols: 80, rows: 24, onData, onExit })
    channel.onmessage(new Uint8Array([104, 105]).buffer)
    expect(onData).toHaveBeenCalledWith(new Uint8Array([104, 105]))
    channel.onmessage({ exit: 3 })
    expect(onExit).toHaveBeenCalledWith(3)
    channel.onmessage({ exit: null })
    expect(onExit).toHaveBeenLastCalledWith(null)
  })

  it("hears output that arrives before the open call resolves", async () => {
    const channel: TerminalEventChannel = { onmessage: () => {} }
    const onData = vi.fn<(bytes: Uint8Array) => void>()
    const invoke = vi.fn<() => Promise<unknown>>(async () => {
      channel.onmessage(new Uint8Array([36, 32]).buffer)
      return 1
    })
    const terminals = createTauriTerminals(invoke as never, () => channel)
    await terminals.open({ cols: 80, rows: 24, onData, onExit: () => {} })
    expect(onData).toHaveBeenCalledWith(new Uint8Array([36, 32]))
  })

  it("sends keystrokes, sizes and the close to the terminal's id", async () => {
    const { invoke, terminals } = setup(42)
    const session = await terminals.open({
      cols: 80,
      rows: 24,
      onData: () => {},
      onExit: () => {},
    })
    await session.write("ls\r")
    await session.resize(100, 30)
    await session.close()
    expect(invoke).toHaveBeenCalledWith("terminal_write", {
      id: 42,
      data: "ls\r",
    })
    expect(invoke).toHaveBeenCalledWith("terminal_resize", {
      id: 42,
      cols: 100,
      rows: 30,
    })
    expect(invoke).toHaveBeenCalledWith("terminal_close", { id: 42 })
  })

  it("lets go of a terminal once all that the shell sent has come", async () => {
    const { channel, invoke, terminals } = setup()
    const onData = vi.fn<(bytes: Uint8Array) => void>()
    const session = await terminals.open({
      cols: 80,
      rows: 24,
      onData,
      onExit: () => {},
    })
    channel.onmessage(new Uint8Array([1, 2]).buffer)
    invoke.mockResolvedValueOnce(5)
    const done = vi.fn<() => void>()
    const released = session.release().then(done)
    await Promise.resolve()
    await Promise.resolve()
    expect(invoke).toHaveBeenLastCalledWith("terminal_release", { id: 7 })
    expect(done).not.toHaveBeenCalled()
    channel.onmessage(new Uint8Array([3, 4, 5]).buffer)
    await released
    expect(onData).toHaveBeenCalledTimes(2)
  })

  it("takes a terminal that another window let go of", async () => {
    const { channel, invoke, terminals } = setup()
    const onData = vi.fn<(bytes: Uint8Array) => void>()
    const session = await terminals.take(9, { onData, onExit: () => {} })
    expect(invoke).toHaveBeenCalledWith("terminal_take", {
      id: 9,
      events: channel,
    })
    channel.onmessage(new Uint8Array([104]).buffer)
    expect(onData).toHaveBeenCalledWith(new Uint8Array([104]))
    await session.write("ls")
    expect(invoke).toHaveBeenLastCalledWith("terminal_write", {
      id: 9,
      data: "ls",
    })
  })

  it("reports a shell that would not start as a client error", async () => {
    const channel: TerminalEventChannel = { onmessage: () => {} }
    const invoke = vi.fn<() => Promise<unknown>>(async () => {
      throw "could not start /bin/zsh"
    })
    const terminals = createTauriTerminals(invoke as never, () => channel)
    await expect(
      terminals.open({
        cols: 80,
        rows: 24,
        onData: () => {},
        onExit: () => {},
      }),
    ).rejects.toThrow("could not start /bin/zsh")
  })
})
