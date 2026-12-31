// Added by Rocky (not from Typbase).
//
// Clone removal (issue #69) and adding (issue #159) through each client transport. The Worker test
// covers the port; the HTTP and Tauri tests cover each call's public wire
// shape. rocky-core's suite covers the property edit itself.

import { afterEach, describe, expect, it, vi } from "vitest"

import { createHttpClient } from "./http.ts"
import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"
import type { StorageBackend } from "./storage.ts"
import { createTauriClient, type Invoke } from "./tauri.ts"
import type { ChildNote, VaultRef } from "./types.ts"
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

/** What showing a file in a plain note answers: the note became a folder. */
const ADDED: ChildNote = {
  path: "Shared.typ",
  parent: "Plain/Plain.typ",
  rewrites: [],
}

class FakeVault {
  static latest: FakeVault | undefined

  removed: { path: string; parent: string }[] = []
  added: { path: string; place: string }[] = []

  static async open(): Promise<FakeVault> {
    FakeVault.latest = new FakeVault()
    return FakeVault.latest
  }

  async removeClone(path: string, parent: string): Promise<void> {
    this.removed.push({ path, parent })
  }

  async addClone(path: string, place: string) {
    this.added.push({ path, place })
    return ADDED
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

describe("showing a file in another folder across transports", () => {
  it("goes over the Worker port, and back with what moved", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    expect(await client.addClone("Shared.typ", "Plain.typ")).toEqual(ADDED)

    expect(FakeVault.latest?.added).toEqual([
      { path: "Shared.typ", place: "Plain.typ" },
    ])
    client.dispose()
  })

  it("uses the HTTP method and named arguments", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(async () =>
      Response.json(ADDED),
    )
    vi.stubGlobal("fetch", fetchMock)
    const client = createHttpClient({ api: "/api" })

    expect(await client.addClone("Shared.typ", "Plain.typ")).toEqual(ADDED)

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/vault/addClone",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path: "Shared.typ", place: "Plain.typ" }),
      }),
    )
  })

  it("uses the native command and named arguments", async () => {
    const invoke = vi.fn<Invoke>(async () => ADDED as never)
    const client = createTauriClient(invoke as Invoke)

    expect(await client.addClone("Shared.typ", "Plain.typ")).toEqual(ADDED)

    expect(invoke).toHaveBeenCalledWith("add_clone", {
      path: "Shared.typ",
      place: "Plain.typ",
    })
  })
})
