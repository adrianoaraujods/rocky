// Added by Rocky (not from Typbase).
//
// The saved window layout (issue #87) through each client transport. The
// Worker test covers the port; HTTP and Tauri cover the public wire shape.

import { afterEach, describe, expect, it, vi } from "vitest"

import { createHttpClient } from "./http.ts"
import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"
import type { StorageBackend } from "./storage.ts"
import { createTauriClient, type Invoke } from "./tauri.ts"
import type { VaultRef } from "./types.ts"
import { createWorkerClient } from "./worker-client.ts"

const saved = '{"version":1}'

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

class FakeVault {
  static async open(): Promise<FakeVault> {
    return new FakeVault()
  }

  written: string[] = []

  async readLayout(): Promise<string | null> {
    return saved
  }

  async writeLayout(layout: string): Promise<undefined> {
    this.written.push(layout)
    return undefined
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

describe("the saved layout across transports", () => {
  it("reads and writes the layout over the Worker port", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    await expect(client.readLayout()).resolves.toBe(saved)
    await expect(client.writeLayout('{"version":2}')).resolves.toBeUndefined()
    client.dispose()
  })

  it("uses the HTTP methods, with the layout as text", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(
      async (url) =>
        new Response(
          url.endsWith("readLayout") ? JSON.stringify(saved) : "null",
          {
            status: 200,
          },
        ),
    )
    vi.stubGlobal("fetch", fetchMock)
    const client = createHttpClient({ api: "/api" })

    await expect(client.readLayout()).resolves.toBe(saved)
    await client.writeLayout('{"version":2}')
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/vault/readLayout",
      expect.objectContaining({ method: "POST", body: "{}" }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/vault/writeLayout",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ layout: '{"version":2}' }),
      }),
    )
  })

  it("uses the native commands", async () => {
    const calls: { command: string; args?: Record<string, unknown> }[] = []
    const invoke = (async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args })
      return command === "read_layout" ? saved : undefined
    }) as Invoke
    const client = createTauriClient(invoke)

    await expect(client.readLayout()).resolves.toBe(saved)
    await client.writeLayout('{"version":2}')
    expect(calls).toEqual([
      { command: "read_layout", args: undefined },
      { command: "write_layout", args: { layout: '{"version":2}' } },
    ])
  })
})
