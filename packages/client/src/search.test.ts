// Full-text search (issue #71) through each client transport. The Worker test
// covers the port; the HTTP and Tauri tests cover each call's public wire
// shape. rocky-core's suite covers matching and context extraction.

import { afterEach, describe, expect, it, vi } from "vitest"

import { createHttpClient } from "./http.ts"
import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"
import type { StorageBackend } from "./storage.ts"
import { createTauriClient, type Invoke } from "./tauri.ts"
import type { SearchResult, VaultRef } from "./types.ts"
import { createWorkerClient } from "./worker-client.ts"

const deliver = (
  receive: ((event: MessageEvent) => void) | undefined,
  message: unknown,
) => {
  queueMicrotask(() => receive?.({ data: message } as MessageEvent))
}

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

const results: SearchResult[] = [
  {
    path: "Work/Plan.typ",
    matches: [
      { line: 2, context: "First milestone" },
      { line: 4, context: "The MILESTONE ships Friday" },
    ],
  },
]

class FakeVault {
  static latest: FakeVault | undefined

  queries: string[] = []

  static async open(): Promise<FakeVault> {
    FakeVault.latest = new FakeVault()
    return FakeVault.latest
  }

  async search(query: string): Promise<SearchResult[]> {
    this.queries.push(query)
    return results
  }

  async sweepStep(): Promise<{ done: boolean }> {
    return { done: true }
  }
}

const options: ServeOptions = {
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

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("full-text search across transports", () => {
  it("returns matching notes and context over the Worker port", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    expect(await client.search("milestone")).toEqual(results)
    expect(FakeVault.latest?.queries).toEqual(["milestone"])

    client.dispose()
  })

  it("uses the HTTP method and named query argument", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(
      async () => new Response(JSON.stringify(results), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const client = createHttpClient({ api: "/api" })

    expect(await client.search("milestone")).toEqual(results)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/vault/search",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ query: "milestone" }),
      }),
    )
  })

  it("uses the native command and named query argument", async () => {
    const calls: { command: string; args?: Record<string, unknown> }[] = []
    const invoke = (async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args })
      return results
    }) as Invoke
    const client = createTauriClient(invoke)

    expect(await client.search("milestone")).toEqual(results)
    expect(calls).toEqual([
      {
        command: "search",
        args: { query: "milestone" },
      },
    ])
  })
})
