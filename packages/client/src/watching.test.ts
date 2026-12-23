// The watcher's sweeps (issue #60) on the Worker transport: one at a time,
// with room for calls between them however slow the vault's storage is.

import { afterEach, expect, it, vi } from "vitest"

import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"

afterEach(() => vi.useRealTimers())

it("waits longer between slow sweeps, and never queues them up", async () => {
  vi.useFakeTimers()
  const sweeps: number[] = []
  const vault = {
    // A sweep of this vault takes two seconds.
    async rescan() {
      sweeps.push(performance.now())
      await new Promise((resolve) => setTimeout(resolve, 2000))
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

  // After 1 s, and then 20 s after each one ends.
  expect(sweeps.map((at) => Math.round((at - sweeps[0]) / 1000))).toEqual([
    0, 22, 44,
  ])
})
