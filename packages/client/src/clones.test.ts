// Added by Rocky (not from Typbase).
//
// Clone removal (issue #69) through each client transport. The Worker test
// covers the port; the HTTP and Tauri tests cover each call's public wire
// shape. rocky-core's suite covers the property edit itself.

import { afterEach, describe, expect, it, vi } from "vitest"

import { createHttpClient } from "./http.ts"
import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"
import type { StorageBackend } from "./storage.ts"
import { createTauriClient, type Invoke } from "./tauri.ts"
import type { VaultRef } from "./types.ts"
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

class FakeVault {
  static latest: FakeVault | undefined

  removed: { path: string; parent: string }[] = []

  static async open(): Promise<FakeVault> {
    FakeVault.latest = new FakeVault()
    return FakeVault.latest
  }

  async removeClone(path: string, parent: string): Promise<void> {
    this.removed.push({ path, parent })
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

describe("clone removal across transports", () => {
  it("passes the note and exact clone parent over the Worker port", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    await client.removeClone("Shared.typ", "Plain.typ")

    expect(FakeVault.latest?.removed).toEqual([
      { path: "Shared.typ", parent: "Plain.typ" },
    ])
    client.dispose()
  })

  it("uses the HTTP method and named arguments", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(
      async () => new Response("null", { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const client = createHttpClient({ api: "/api" })

    await client.removeClone("Shared.typ", "Archive")

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/vault/removeClone",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path: "Shared.typ", parent: "Archive" }),
      }),
    )
  })

  it("uses the native command and named arguments", async () => {
    const calls: { command: string; args?: Record<string, unknown> }[] = []
    const invoke = (async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args })
      return undefined
    }) as Invoke
    const client = createTauriClient(invoke)

    await client.removeClone("Shared.typ", "Plain.typ")

    expect(calls).toEqual([
      {
        command: "remove_clone",
        args: { path: "Shared.typ", parent: "Plain.typ" },
      },
    ])
  })
})
