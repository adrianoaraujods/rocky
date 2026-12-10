// Added by Rocky (not from Typbase).
//
// The link-rewrite API (issue #67) through the Worker transport: a
// rename's or a move's rewrites come back over the port, and applying
// them rewrites the link in the note that carried it. The vault itself
// is a fake over an in-memory map — rocky-core's own suite covers the
// planning and applying; this test covers the wire.

import { describe, expect, it, vi } from "vitest"

import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"
import type { StorageBackend } from "./storage.ts"
import type { LinkRewrite, VaultRef } from "./types.ts"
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

const HOME = '#link("rocky:Ideas")[link]\n'
const PLAN = '#link("rocky:/Work/Note.typ")[link]\n'

/** A vault over an in-memory map, answering the calls this test makes. */
class FakeVault {
  #notes = new Map<string, string>([
    ["Home.typ", HOME],
    ["Ideas.typ", "= Ideas\n"],
    ["Plan.typ", PLAN],
    ["Work/Note.typ", "= Note\n"],
  ])

  static async open(): Promise<FakeVault> {
    return new FakeVault()
  }

  async readNote(path: string): Promise<string> {
    return this.#notes.get(path) ?? ""
  }

  /** The watcher's sweep finds nothing ever changed (issue #60). */
  async rescan(): Promise<undefined> {
    return undefined
  }

  async renameRewrites(path: string, name: string): Promise<LinkRewrite[]> {
    if (path !== "Ideas.typ" || name !== "Thoughts") return []
    // Home.typ's bare link `rocky:Ideas` no longer resolves after the
    // rename; its target text is what changes.
    const text = this.#notes.get("Home.typ") ?? ""
    const at = text.indexOf("rocky:Ideas") + "rocky:".length
    return [
      {
        note: "Home.typ",
        from: at,
        to: at + "Ideas".length,
        oldTarget: "Ideas",
        newTarget: "Thoughts",
      },
    ]
  }

  async moveRewrites(path: string, folder: string): Promise<LinkRewrite[]> {
    if (path !== "Work/Note.typ" || folder !== "B") return []
    // Plan.typ's vault-root link no longer points at the note after the
    // move; its target text is what changes.
    const text = this.#notes.get("Plan.typ") ?? ""
    const at = text.indexOf("/Work/Note.typ")
    return [
      {
        note: "Plan.typ",
        from: at,
        to: at + "/Work/Note.typ".length,
        oldTarget: "/Work/Note.typ",
        newTarget: "/B/Note.typ",
      },
    ]
  }

  async applyLinkRewrites(rewrites: LinkRewrite[]): Promise<void> {
    for (const rewrite of rewrites) {
      const text = this.#notes.get(rewrite.note) ?? ""
      // A rewrite whose note no longer carries its old target there is
      // skipped, stale — as rocky-core skips it.
      if (text.slice(rewrite.from, rewrite.to) !== rewrite.oldTarget) continue
      this.#notes.set(
        rewrite.note,
        text.slice(0, rewrite.from) +
          rewrite.newTarget +
          text.slice(rewrite.to),
      )
    }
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

describe("the link-rewrite API over the Worker transport", () => {
  it("brings a rename's rewrites back, and applying them rewrites the link", async () => {
    // The watcher's sweep (issue #60) must not fire during the test.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    const rewrites = await client.renameRewrites("Ideas.typ", "Thoughts")

    expect(rewrites).toEqual([
      {
        note: "Home.typ",
        from: 13,
        to: 18,
        oldTarget: "Ideas",
        newTarget: "Thoughts",
      },
    ])

    await client.applyLinkRewrites(rewrites)

    expect(await client.readNote("Home.typ")).toBe(
      '#link("rocky:Thoughts")[link]\n',
    )
    client.dispose()
    vi.useRealTimers()
  })

  it("brings a move's rewrites back, and applying them rewrites the link", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    const [app, worker] = portPair()
    serveVault(worker, options)
    const client = createWorkerClient(app)
    await client.openVault({ kind: "browser", name: "Notes" })

    const rewrites = await client.moveRewrites("Work/Note.typ", "B")

    expect(rewrites).toEqual([
      {
        note: "Plan.typ",
        from: 13,
        to: 27,
        oldTarget: "/Work/Note.typ",
        newTarget: "/B/Note.typ",
      },
    ])

    await client.applyLinkRewrites(rewrites)

    expect(await client.readNote("Plan.typ")).toBe(
      '#link("rocky:/B/Note.typ")[link]\n',
    )
    client.dispose()
    vi.useRealTimers()
  })
})
