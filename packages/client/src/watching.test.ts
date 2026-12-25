// The watcher's sweeps (issue #60) on the Worker transport: one at a time,
// calls going between their steps, with room for calls between them however slow the vault's storage is.

import { afterEach, expect, it, vi } from "vitest"

import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"

afterEach(() => vi.useRealTimers())

it("waits longer between slow sweeps, and never queues them up", async () => {
  vi.useFakeTimers()
  const sweeps: number[] = []
  const vault = {
    // A sweep of this vault takes two seconds.
    async sweepStep() {
      sweeps.push(performance.now())
      await new Promise((resolve) => setTimeout(resolve, 2000))
      return { done: true }
    },
  }
  let receive: ((event: MessageEvent) => void) | undefined
  const port: Port = {
    postMessage() {},
    addEventListener: (_type, listener) => {
      receive = listener
    },
  }
  serveVault(port, {
    load: async () => ({ Vault: { open: async () => vault } }),
    openStorage: async () => ({}),
  } as unknown as ServeOptions)
  receive?.({
    data: {
      id: 0,
      method: "openVault",
      args: [{ kind: "browser", name: "Notes" }],
    },
  } as MessageEvent)

  await vi.advanceTimersByTimeAsync(60_000)

  // The first reads the notes, at once; then after 1 s, and then 20 s after
  // each one ends.
  expect(sweeps.map((at) => Math.round((at - sweeps[0]) / 1000))).toEqual([
    0, 3, 25, 47,
  ])
})

it("answers a call between two steps of a sweep, not after the whole of it", async () => {
  vi.useFakeTimers()
  let steps = -1
  const delta = { added: [], removed: [], changed: ["Ideas.md"] }
  const vault = {
    // Ten steps of a tenth of a second each.
    async sweepStep() {
      await new Promise((resolve) => setTimeout(resolve, 100))
      steps++
      // The first sweep, which reads the notes of the vault just opened.
      if (steps === 0) return { done: true }
      return steps === 10 ? { done: true, delta } : { done: false }
    },
    readNote: async () => "text",
  }
  let receive: ((event: MessageEvent) => void) | undefined
  const posted: unknown[] = []
  serveVault(
    {
      postMessage: (message) => posted.push(message),
      addEventListener: (_type, listener) => {
        receive = listener
      },
    },
    {
      load: async () => ({ Vault: { open: async () => vault } }),
      openStorage: async () => ({}),
    } as unknown as ServeOptions,
  )
  const send = (data: object) => receive?.({ data } as MessageEvent)
  send({
    id: 0,
    method: "openVault",
    args: [{ kind: "browser", name: "Notes" }],
  })
  // The next sweep starts a second after the first; this is in its third step.
  await vi.advanceTimersByTimeAsync(1350)
  posted.length = 0
  send({ id: 1, method: "readNote", args: ["Ideas.md"] })

  await vi.advanceTimersByTimeAsync(100)
  expect(posted).toEqual([{ id: 1, ok: true, value: "text" }])
  expect(steps).toBe(3)

  await vi.advanceTimersByTimeAsync(800)
  expect(posted.slice(1)).toEqual([{ event: "vaultChanged", delta }])
})
