// Added by Rocky (not from Typbase).
//
// CSS snippet discovery (issue #72) through each client transport. The
// Worker test covers the port; HTTP and Tauri cover the public wire shape.

import { afterEach, describe, expect, it, vi } from "vitest"

import { createHttpClient } from "./http.ts"
import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"
import type { StorageBackend } from "./storage.ts"
import { createTauriClient, type Invoke } from "./tauri.ts"
import type { Snippet, VaultRef } from "./types.ts"
import { createWorkerClient } from "./worker-client.ts"

const snippets: Snippet[] = [
  { name: "accent.css", css: ":root { --primary: rebeccapurple; }" },
]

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

  async listSnippets(): Promise<Snippet[]> {
    return snippets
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

describe("CSS snippets across transports", () => {
  it("reads the vault's snippets over the Worker port", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    await expect(client.listSnippets()).resolves.toEqual(snippets)
    client.dispose()
  })

  it("uses the HTTP method with no arguments", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(
      async () => new Response(JSON.stringify(snippets), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const client = createHttpClient({ api: "/api" })

    await expect(client.listSnippets()).resolves.toEqual(snippets)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/vault/listSnippets",
      expect.objectContaining({ method: "POST", body: "{}" }),
    )
  })

  it("uses the native command with no arguments", async () => {
    const calls: { command: string; args?: Record<string, unknown> }[] = []
    const invoke = (async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args })
      return snippets
    }) as Invoke
    const client = createTauriClient(invoke)

    await expect(client.listSnippets()).resolves.toEqual(snippets)
    expect(calls).toEqual([{ command: "list_snippets", args: undefined }])
  })
})
