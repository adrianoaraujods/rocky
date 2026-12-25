// Searchable text for a plugin's document type (issue #94) through each client
// transport: the Worker test covers the port; the HTTP and Tauri tests cover
// each call's public wire shape. rocky-core's suite covers the index.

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

  calls: unknown[][] = []

  static async open(): Promise<FakeVault> {
    FakeVault.latest = new FakeVault()
    return FakeVault.latest
  }

  pendingText(documentType: string): string[] {
    this.calls.push(["pendingText", documentType])
    return ["Papers/One.pdf"]
  }

  async contentHash(path: string): Promise<string | undefined> {
    return path === "Papers/One.pdf" ? "0f" : undefined
  }

  async setText(
    path: string,
    pages: string[],
    hash: string,
  ): Promise<undefined> {
    this.calls.push(["setText", path, pages, hash])
    return undefined
  }

  async clearText(documentType: string): Promise<undefined> {
    this.calls.push(["clearText", documentType])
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

describe("searchable file text across transports", () => {
  it("lists, sets and clears a document type's text over the Worker port", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    expect(await client.pendingText("pdf")).toEqual(["Papers/One.pdf"])
    expect(await client.contentHash("Papers/One.pdf")).toBe("0f")
    expect(await client.contentHash("Gone.pdf")).toBeNull()
    await client.setText("Papers/One.pdf", ["page one", "page two"], "0f")
    await client.clearText("pdf")

    expect(FakeVault.latest?.calls).toEqual([
      ["pendingText", "pdf"],
      ["setText", "Papers/One.pdf", ["page one", "page two"], "0f"],
      ["clearText", "pdf"],
    ])
    client.dispose()
  })

  it("uses the HTTP methods and named arguments", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(
      async () =>
        new Response(JSON.stringify(["Papers/One.pdf"]), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const client = createHttpClient({ api: "/api" })

    expect(await client.pendingText("pdf")).toEqual(["Papers/One.pdf"])
    await client.contentHash("Papers/One.pdf")
    await client.setText("Papers/One.pdf", ["a"], "0f")
    await client.clearText("pdf")

    const sent = fetchMock.mock.calls as unknown as [string, RequestInit][]
    expect(sent.map(([url, init]) => [url, init.body])).toEqual([
      ["/api/vault/pendingText", JSON.stringify({ documentType: "pdf" })],
      ["/api/vault/contentHash", JSON.stringify({ path: "Papers/One.pdf" })],
      [
        "/api/vault/setText",
        JSON.stringify({ path: "Papers/One.pdf", pages: ["a"], hash: "0f" }),
      ],
      ["/api/vault/clearText", JSON.stringify({ documentType: "pdf" })],
    ])
  })

  it("uses the native commands and named arguments", async () => {
    const calls: { command: string; args?: Record<string, unknown> }[] = []
    const invoke = (async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args })
      return []
    }) as Invoke
    const client = createTauriClient(invoke)

    await client.pendingText("pdf")
    await client.contentHash("Papers/One.pdf")
    await client.setText("Papers/One.pdf", ["a"], "0f")
    await client.clearText("pdf")

    expect(calls).toEqual([
      { command: "pending_text", args: { documentType: "pdf" } },
      { command: "content_hash", args: { path: "Papers/One.pdf" } },
      {
        command: "set_text",
        args: { path: "Papers/One.pdf", pages: ["a"], hash: "0f" },
      },
      { command: "clear_text", args: { documentType: "pdf" } },
    ])
  })
})
