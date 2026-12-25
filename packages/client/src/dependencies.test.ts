// Added by Rocky (not from Typbase).
//
// The dependency queries and the vault file read (issue #68) through the
// Worker transport: used-by, dependents and a file's bytes come back over
// the port. The vault itself is a fake over in-memory maps — rocky-core's
// own suite covers the indexing and the transitive walk; this test covers
// the wire, including that bytes travel as a `Uint8Array` and a missing
// path resolves to `null`.

import { describe, expect, it, vi } from "vitest"

import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"
import type { StorageBackend } from "./storage.ts"
import type { VaultRef } from "./types.ts"
import { createWorkerClient } from "./worker-client.ts"

const deliver = (
  receive: ((event: MessageEvent) => void) | undefined,
  message: unknown,
) => {
  queueMicrotask(() => receive?.({ data: message } as MessageEvent))
}

/** A pair of ports wired to each other, as a `MessageChannel` pair is. */
function portPair(): [Port, Port] {
  let toWorker: ((event: MessageEvent) => void) | undefined
  let toApp: ((event: MessageEvent) => void) | undefined
  return [
    {
      postMessage: (message) => deliver(toWorker, message),
      addEventListener: (_type, listener) => {
        toApp = listener as (event: MessageEvent) => void
      },
    },
    {
      postMessage: (message) => deliver(toApp, message),
      addEventListener: (_type, listener) => {
        toWorker = listener as (event: MessageEvent) => void
      },
    },
  ]
}

const encode = (text: string) => new TextEncoder().encode(text)

/** A vault over in-memory maps, answering the calls this test makes. */
class FakeVault {
  #files = new Map<string, Uint8Array>([
    ["A.typ", encode('#import "B.typ"\n')],
    ["B.typ", encode('#import "C.typ"\n')],
    ["C.typ", encode("= C\n")],
    ["logo.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])],
  ])
  #dependencies = new Map<string, string[]>([
    ["A.typ", ["B.typ"]],
    ["B.typ", ["C.typ"]],
  ])

  static async open(): Promise<FakeVault> {
    return new FakeVault()
  }

  /** The notes that embed `path` directly, sorted. */
  usedBy(path: string): string[] {
    return [...this.#dependencies.entries()]
      .filter(([, deps]) => deps.includes(path))
      .map(([note]) => note)
      .toSorted()
  }

  /** Every note that depends on `path`, directly or transitively, sorted. */
  dependents(path: string): string[] {
    const seen = new Set<string>()
    const queue = [path]
    while (queue.length > 0) {
      const current = queue.pop()!
      for (const [note, deps] of this.#dependencies) {
        if (note !== path && deps.includes(current) && !seen.has(note)) {
          seen.add(note)
          queue.push(note)
        }
      }
    }
    return [...seen].toSorted()
  }

  /** The file's bytes, or `undefined` when it is not in the index. */
  async readFile(path: string): Promise<Uint8Array | undefined> {
    return this.#files.get(path)
  }

  /** The watcher's sweep finds nothing ever changed (issue #60). */
  async sweepStep(): Promise<{ done: boolean }> {
    return { done: true }
  }
}

const options: ServeOptions = {
  // The fake stands in for the `rocky-wasm` module the worker loads.
  load: async () =>
    ({
      Vault: FakeVault,
      readProperties: () => {
        throw new Error("not used by these tests")
      },
      writeProperties: () => {
        throw new Error("not used by these tests")
      },
    }) as unknown as Awaited<ReturnType<ServeOptions["load"]>>,
  openStorage: async (_vault: VaultRef) => ({}) as unknown as StorageBackend,
}

/** Opens a vault over the Worker transport, with the watcher held still. */
async function openedClient(): Promise<{
  client: ReturnType<typeof createWorkerClient>
  restore: () => void
}> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const [app, worker] = portPair()
  serveVault(worker, options)
  const client = createWorkerClient(app)
  await client.openVault({ kind: "browser", name: "Notes" })
  return {
    client,
    restore: () => {
      client.dispose()
      vi.useRealTimers()
    },
  }
}

describe("the dependency queries over the Worker transport", () => {
  it("answers used-by with the notes that embed the path directly", async () => {
    const { client, restore } = await openedClient()

    expect(await client.usedBy("C.typ")).toEqual(["B.typ"])
    expect(await client.usedBy("B.typ")).toEqual(["A.typ"])
    expect(await client.usedBy("A.typ")).toEqual([])

    restore()
  })

  it("answers dependents with the transitive closure", async () => {
    const { client, restore } = await openedClient()

    // A imports B imports C: editing C invalidates both B and A.
    expect(await client.dependents("C.typ")).toEqual(["A.typ", "B.typ"])
    expect(await client.dependents("B.typ")).toEqual(["A.typ"])
    expect(await client.dependents("A.typ")).toEqual([])

    restore()
  })
})

describe("the vault file read over the Worker transport", () => {
  it("brings a note's bytes back as a Uint8Array", async () => {
    const { client, restore } = await openedClient()

    const bytes = await client.readFile("C.typ")

    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(bytes).toEqual(encode("= C\n"))

    restore()
  })

  it("brings an image's bytes back as a Uint8Array", async () => {
    const { client, restore } = await openedClient()

    const bytes = await client.readFile("logo.png")

    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(bytes).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))

    restore()
  })

  it("resolves a path that is not in the index to null", async () => {
    const { client, restore } = await openedClient()

    expect(await client.readFile("Nowhere.typ")).toBeNull()
    expect(await client.readFile("logo.png")).toBeInstanceOf(Uint8Array)

    restore()
  })
})
