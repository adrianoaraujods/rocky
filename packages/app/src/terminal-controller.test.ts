import type {
  TerminalHost,
  TerminalListener,
  TerminalOptions,
  TerminalSession,
} from "@rocky/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { FakeFitAddon, FakeTerminal } from "./test-xterm.ts"

vi.mock("@xterm/xterm", async () => ({
  Terminal: (await import("./test-xterm.ts")).FakeTerminal,
}))
vi.mock("@xterm/addon-fit", async () => ({
  FitAddon: (await import("./test-xterm.ts")).FakeFitAddon,
}))
vi.mock("@xterm/addon-serialize", async () => ({
  SerializeAddon: (await import("./test-xterm.ts")).FakeSerializeAddon,
}))

const { createTerminalController } = await import("./terminal-controller.ts")

/** A host whose shells the test drives: what they print, when they end. */
function fakeHost() {
  const opened: {
    options: TerminalOptions
    /** The window that has it hears it; none does while it is released. */
    listener?: TerminalListener
    written: string[]
    sizes: [number, number][]
    closed: number
    session: TerminalSession
  }[] = []
  let release: (() => void) | undefined
  let hold: Promise<void> | undefined
  const host: TerminalHost = {
    async open(options) {
      if (hold) await hold
      const entry = {
        options,
        listener: options as TerminalListener | undefined,
        written: [] as string[],
        sizes: [] as [number, number][],
        closed: 0,
        session: {
          id: opened.length,
          release: async () => {
            entry.listener = undefined
          },
          write: async (data: string) => {
            entry.written.push(data)
          },
          resize: async (cols: number, rows: number) => {
            entry.sizes.push([cols, rows])
          },
          close: async () => {
            entry.closed += 1
          },
        },
      }
      opened.push(entry)
      return entry.session
    },
    async take(id, listener) {
      const entry = opened[id]
      if (!entry || entry.listener) throw new Error("it is not to be had")
      entry.listener = listener
      return entry.session
    },
  }
  return {
    host,
    opened,
    /** Makes `open` wait until `releaseOpen`. */
    holdOpen() {
      hold = new Promise((resolve) => {
        release = resolve
      })
    },
    releaseOpen() {
      release?.()
    },
  }
}

function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", { cancelable: true, ...init })
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function terminal(): FakeTerminal {
  return FakeTerminal.instances.at(-1)!
}

beforeEach(() => {
  FakeTerminal.instances = []
  FakeFitAddon.fits = 0
  FakeFitAddon.size = undefined
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe("a terminal controller (issue #99)", () => {
  it("starts the shell on the first attach, in the folder and at the fitted size", async () => {
    const { host, opened } = fakeHost()
    FakeFitAddon.size = { cols: 120, rows: 40 }
    const controller = createTerminalController({
      host,
      cwd: "Projects",
      theme: "light",
    })
    expect(opened).toHaveLength(0)
    controller.attach(document.createElement("div"))
    await flush()
    expect(opened).toHaveLength(1)
    expect(opened[0].options).toMatchObject({
      cwd: "Projects",
      cols: 120,
      rows: 40,
    })
    // Attaching again (a tab moved to another panel) keeps the one shell.
    controller.detach()
    controller.attach(document.createElement("div"))
    await flush()
    expect(opened).toHaveLength(1)
  })

  it("shows what the shell prints, bytes as they come", async () => {
    const { host, opened } = fakeHost()
    createTerminalController({ host, cwd: "", theme: "dark" }).attach(
      document.createElement("div"),
    )
    await flush()
    opened[0].options.onData(new TextEncoder().encode("$ "))
    expect(terminal().text).toBe("$ ")
  })

  it("sends typed keys to the shell, holding them until it is up", async () => {
    const { host, opened, holdOpen, releaseOpen } = fakeHost()
    holdOpen()
    createTerminalController({ host, cwd: "", theme: "dark" }).attach(
      document.createElement("div"),
    )
    terminal().type("l")
    terminal().type("s")
    releaseOpen()
    await flush()
    terminal().type("\r")
    await flush()
    expect(opened[0].written.join("")).toBe("ls\r")
  })

  it("tells the shell when the terminal is resized", async () => {
    const { host, opened } = fakeHost()
    createTerminalController({ host, cwd: "", theme: "dark" }).attach(
      document.createElement("div"),
    )
    await flush()
    terminal().resizeTo(100, 30)
    await flush()
    expect(opened[0].sizes).toEqual([[100, 30]])
  })

  it("says when the shell ended and stops sending to it", async () => {
    const { host, opened } = fakeHost()
    createTerminalController({ host, cwd: "", theme: "dark" }).attach(
      document.createElement("div"),
    )
    await flush()
    opened[0].options.onExit(0)
    expect(terminal().text).toContain("Process completed")
    terminal().type("x")
    await flush()
    expect(opened[0].written).toEqual([])
  })

  it("mentions a failing exit code", async () => {
    const { host, opened } = fakeHost()
    createTerminalController({ host, cwd: "", theme: "dark" }).attach(
      document.createElement("div"),
    )
    await flush()
    opened[0].options.onExit(130)
    expect(terminal().text).toContain("130")
  })

  it("shows why a shell could not start", async () => {
    const host: TerminalHost = {
      open: async () => {
        throw new Error("could not start /bin/zsh")
      },
      take: async () => {
        throw new Error("there is none")
      },
    }
    createTerminalController({ host, cwd: "", theme: "dark" }).attach(
      document.createElement("div"),
    )
    await flush()
    expect(terminal().text).toContain("could not start /bin/zsh")
  })

  it("ends the shell and the view when disposed, even while it is starting", async () => {
    const { host, opened, holdOpen, releaseOpen } = fakeHost()
    holdOpen()
    const controller = createTerminalController({
      host,
      cwd: "",
      theme: "dark",
    })
    controller.attach(document.createElement("div"))
    controller.dispose()
    releaseOpen()
    await flush()
    expect(opened[0].closed).toBe(1)
    expect(terminal().disposed).toBe(true)
    controller.dispose()
    expect(opened[0].closed).toBe(1)
  })

  it("closes the shell once when disposed after it started", async () => {
    const { host, opened } = fakeHost()
    const controller = createTerminalController({
      host,
      cwd: "",
      theme: "dark",
    })
    controller.attach(document.createElement("div"))
    await flush()
    controller.dispose()
    await flush()
    expect(opened[0].closed).toBe(1)
  })

  it("follows the app's theme", () => {
    const { host } = fakeHost()
    const controller = createTerminalController({
      host,
      cwd: "",
      theme: "light",
    })
    const light = terminal().options.theme
    controller.setTheme("dark")
    expect(terminal().options.theme).not.toEqual(light)
  })

  it("draws on the app's own page colour, with output colours readable on it", () => {
    const page = document.createElement("div")
    page.style.setProperty("--background", "#102030")
    document.body.append(page)
    const { host } = fakeHost()
    const controller = createTerminalController({
      host,
      cwd: "",
      theme: "light",
    })
    controller.attach(page)
    const light = terminal().options.theme as Record<string, string>
    expect(light.background).toBe("#102030")
    expect(light.cursorAccent).toBe("#102030")
    controller.setTheme("dark")
    const dark = terminal().options.theme as Record<string, string>
    expect(dark.yellow).not.toBe(light.yellow)
    page.remove()
  })

  describe("copy and paste", () => {
    it("copies the selection with Ctrl+Shift+C and keeps the key from the shell", async () => {
      const writeText = vi.fn<(text: string) => Promise<void>>(async () => {})
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } })
      const { host } = fakeHost()
      createTerminalController({ host, cwd: "", theme: "dark" })
      terminal().selection = "hello"
      const pass = terminal().keyHandler!(
        key({ key: "C", ctrlKey: true, shiftKey: true }),
      )
      expect(pass).toBe(false)
      expect(writeText).toHaveBeenCalledWith("hello")
      vi.unstubAllGlobals()
    })

    it("lets Ctrl+C through as an interrupt when nothing is selected", () => {
      const { host } = fakeHost()
      createTerminalController({ host, cwd: "", theme: "dark" })
      expect(terminal().keyHandler!(key({ key: "c", ctrlKey: true }))).toBe(
        true,
      )
    })

    it("does not copy on plain Ctrl+C even with a selection: it stays the interrupt", () => {
      const { host } = fakeHost()
      createTerminalController({ host, cwd: "", theme: "dark" })
      terminal().selection = "x"
      expect(terminal().keyHandler!(key({ key: "c", ctrlKey: true }))).toBe(
        true,
      )
    })

    it("leaves Ctrl+Shift+V to the browser's paste, which xterm then sends", () => {
      const { host } = fakeHost()
      createTerminalController({ host, cwd: "", theme: "dark" })
      expect(
        terminal().keyHandler!(
          key({ key: "V", ctrlKey: true, shiftKey: true }),
        ),
      ).toBe(false)
    })
  })

  it("goes on in another window with its shell and what it showed", async () => {
    const { host, opened } = fakeHost()
    const options = { host, cwd: "", theme: "dark" } as const
    const here = createTerminalController(options)
    here.attach(document.createElement("div"))
    await flush()
    opened[0].listener?.onData(new TextEncoder().encode("$ ls"))
    terminal().resizeTo(100, 30)

    const moved = await here.handOver()
    expect(moved).toEqual({ id: 0, screen: "$ ls", cols: 100, rows: 30 })
    FakeFitAddon.size = { cols: 60, rows: 20 }
    const there = createTerminalController({ ...options, moved })
    await there.arrived
    there.attach(document.createElement("div"))
    await flush()
    here.dispose()
    expect(opened).toHaveLength(1)
    expect(opened[0].closed).toBe(0)
    opened[0].listener?.onData(new TextEncoder().encode(" -l"))
    expect(terminal().text).toBe("$ ls -l")
    expect(opened[0].sizes.at(-1)).toEqual([60, 20])
    terminal().type("x")
    expect(opened[0].written).toEqual(["x"])
    there.dispose()
    expect(opened[0].closed).toBe(1)
  })

  it("has its shell again when no window took it", async () => {
    const { host, opened } = fakeHost()
    const controller = createTerminalController({
      host,
      cwd: "",
      theme: "dark",
    })
    expect(await controller.handOver()).toBeUndefined()
    controller.attach(document.createElement("div"))
    await flush()
    await controller.handOver()
    await controller.takeBack()
    opened[0].listener?.onData(new TextEncoder().encode("$ "))
    expect(terminal().text).toBe("$ ")
    controller.dispose()
    expect(opened[0].closed).toBe(1)
  })

  it("moves without a shell once that ended", async () => {
    const { host, opened } = fakeHost()
    const options = { host, cwd: "", theme: "dark" } as const
    const here = createTerminalController(options)
    here.attach(document.createElement("div"))
    await flush()
    opened[0].listener?.onExit(0)
    const moved = await here.handOver()
    expect(moved?.id).toBeUndefined()
    const there = createTerminalController({ ...options, moved })
    await there.arrived
    there.attach(document.createElement("div"))
    await flush()
    expect(opened).toHaveLength(1)
    expect(terminal().text).toContain("Process completed")
  })
})
