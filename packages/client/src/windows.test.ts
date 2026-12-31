import { expect, it, vi } from "vitest"

import {
  createTauriWindows,
  type TauriEvents,
  type WindowsHost,
} from "./windows.ts"

/** The shell's part, with pages that hear its events a little later. */
function shell() {
  const handlers = new Map<string, Set<(event: { payload: unknown }) => void>>()
  const listening: string[] = []
  let slow = 0
  const events: TauriEvents = {
    async emit(event, payload) {
      // A larger message may take longer to get to the shell.
      for (let turn = slow; turn > 0; turn--) await Promise.resolve()
      slow = 0
      for (const handler of handlers.get(event) ?? [])
        handler({ payload: structuredClone(payload) })
    },
    async listen(event, handler) {
      const all = handlers.get(event) ?? new Set()
      handlers.set(event, all.add(handler))
      return () => void all.delete(handler)
    },
  }
  const place = { width: 800, height: 600, maximized: false }
  const watched: (() => void)[] = []
  const calls = vi.fn<(command: string, args?: unknown) => void>()
  const page = (label: string): Promise<WindowsHost> =>
    createTauriWindows(
      (async (command: string, args?: unknown) => {
        calls(command, args)
        if (command === "window_listens") listening.push(label)
        if (command === "other_windows")
          return listening.filter((one) => one !== label)
        if (command === "window_place") return place
        return undefined
      }) as never,
      {
        label,
        onMoved: async (handler) => {
          watched.push(handler)
          return () => {}
        },
        onResized: async () => () => {},
      },
      events,
    )
  return {
    page,
    calls,
    place,
    moved: () => watched.forEach((handler) => handler()),
    slowNext: () => (slow = 20),
    async close(label: string) {
      listening.splice(listening.indexOf(label), 1)
      await events.emit("window-closed", label)
    },
  }
}

it("messages arrive in the order they were sent, at all or at one", async () => {
  const { page, slowNext } = shell()
  const [main, one, two] = [
    await page("main"),
    await page("window-1"),
    await page("window-2"),
  ]
  const heard: string[] = []
  one.listen((message, from) => heard.push(`1 ${from} ${String(message)}`))
  two.listen((message, from) => heard.push(`2 ${from} ${String(message)}`))
  main.listen((message) => heard.push(`main ${String(message)}`))
  slowNext()
  main.tell("a")
  main.tell("b", "window-2")
  await vi.waitFor(() =>
    expect(heard).toEqual(["1 main a", "2 main a", "2 main b"]),
  )
})

it("keeps what comes before the page listens to it", async () => {
  const { page } = shell()
  const [main, one] = [await page("main"), await page("window-1")]
  const answer = one.ask("join", "main")
  main.listen((message, from) => `${from}: ${String(message)}`)
  expect(await answer).toBe("window-1: join")
})

it("an answer that fails says why", async () => {
  const { page } = shell()
  const [main, one] = [await page("main"), await page("window-1")]
  one.listen(() => {
    throw new Error("the disk is full")
  })
  await expect(main.ask("save", "window-1")).rejects.toThrow("the disk is full")
})

it("does not wait for a window that is gone, or goes", async () => {
  const { page, close } = shell()
  const [main] = [await page("main"), await page("window-1")]
  expect(await main.ask("save", "window-9")).toBeUndefined()
  const gone = vi.fn<(name: string) => void>()
  main.watchClosed(gone)
  const answer = main.ask("save", "window-1")
  await Promise.resolve()
  await close("window-1")
  expect(await answer).toBeUndefined()
  expect(gone).toHaveBeenCalledExactlyOnceWith("window-1")
})

it("tells where the window is once it rests", async () => {
  vi.useFakeTimers()
  try {
    const { page, place, moved } = shell()
    const main = await page("main")
    const onPlace = vi.fn<(place: unknown) => void>()
    const stop = main.watchPlace(onPlace)
    await vi.advanceTimersByTimeAsync(0)
    expect(onPlace).toHaveBeenLastCalledWith(place)
    moved()
    moved()
    await vi.advanceTimersByTimeAsync(1000)
    expect(onPlace).toHaveBeenCalledTimes(2)
    stop()
  } finally {
    vi.useRealTimers()
  }
})
