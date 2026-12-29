// A vault just opened on the Worker transport: its files are listed, and its
// notes are read while the calls that do not need them are answered.

import { expect, it } from "vitest"

import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"

/** When the calls these tests make get their turn, as the core says it. */
const TURNS: Record<string, "files" | "notes"> = {
  tree: "files",
  readNote: "files",
  writeNote: "files",
  listNotes: "notes",
  clearText: "notes",
}

/** Serves a vault whose first sweep ends when the test says so. */
function openedVault(options: Partial<ServeOptions> = {}) {
  const ran: string[] = []
  const events: unknown[] = []
  let ending: { failure?: Error } | undefined
  const run =
    (name: string) =>
    async (...args: unknown[]) => {
      ran.push([name, ...args].join(" "))
      return name
    }
  const vault = {
    // Steps end one by one, so that calls go between them.
    sweepStep: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      if (!ending) return { done: false }
      const { failure } = ending
      ending = undefined
      if (failure) throw failure
      return { done: true }
    },
    free: () => {},
    tree: () => "tree",
    readNote: run("readNote"),
    writeNote: run("writeNote"),
    rename: run("rename"),
    listNotes: run("listNotes"),
    clearText: run("clearText"),
  }
  let receive: ((event: MessageEvent) => void) | undefined
  const waiting = new Map<number, (answer: unknown) => void>()
  const port: Port = {
    postMessage: (message) => {
      const { id, ...rest } = message as { id?: number }
      if (id === undefined) events.push(rest)
      else waiting.get(id)?.(rest)
    },
    addEventListener: (_type, listener) => {
      receive = listener
    },
  }
  serveVault(port, {
    load: async () => ({
      Vault: { open: async () => vault },
      turnOf: (call: string) => TURNS[call] ?? "changes",
    }),
    openStorage: async () => ({}),
    ...options,
  } as unknown as ServeOptions)
  let id = 0
  const call = (method: string, ...args: unknown[]) =>
    new Promise<{ ok: boolean; value?: unknown; error?: unknown }>(
      (resolve) => {
        waiting.set(++id, resolve as (answer: unknown) => void)
        receive?.({ data: { id, method, args } } as MessageEvent)
      },
    )
  const open = () => call("openVault", { kind: "browser", name: "Notes" })
  const end = (failure?: Error) => {
    ending = { failure }
  }
  return { call, open, ran, events, end }
}

it("answers what needs no index before the notes are read", async () => {
  const { call, open, ran, end } = openedVault()
  await open()
  const notes = call("listNotes")
  // The app sends this on every opening; it leaves the files alone.
  const cleared = call("clearText", "pdf")

  expect(await call("tree")).toEqual({ ok: true, value: "tree" })
  expect(await call("readNote", "A.md")).toMatchObject({ ok: true })
  expect(await call("writeNote", "A.md", "a")).toMatchObject({ ok: true })
  expect(ran).toEqual(["readNote A.md", "writeNote A.md a"])

  end()
  expect(await notes).toMatchObject({ ok: true })
  expect(await cleared).toMatchObject({ ok: true })
  expect(ran.slice(2)).toEqual(["listNotes", "clearText pdf"])
})

it("keeps saves and reads after a rename that waits", async () => {
  const { call, open, ran, end } = openedVault()
  await open()
  const calls = [
    call("writeNote", "A.md", "a"),
    call("rename", "A.md", "B"),
    call("writeNote", "B.md", "b"),
    call("readNote", "B.md"),
  ]
  await calls[0]
  // Long enough for a few steps of the sweep.
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(ran).toEqual(["writeNote A.md a"])

  end()
  await Promise.all(calls)
  expect(ran).toEqual([
    "writeNote A.md a",
    "rename A.md B",
    "writeNote B.md b",
    "readNote B.md",
  ])
})

it("fails only what needs the notes when they cannot be read, and tells when they are", async () => {
  const { call, open, ran, events, end } = openedVault()
  await open()
  const notes = call("listNotes")
  const rename = call("rename", "A.md", "B")
  const save = call("writeNote", "C.md", "c")

  end(new Error("offline"))
  const offline = { ok: false, error: { message: "offline" } }
  expect(await notes).toMatchObject(offline)
  expect(await rename).toMatchObject(offline)
  expect(await save).toMatchObject({ ok: true })
  expect(ran).toEqual(["writeNote C.md c"])
  expect(events).toEqual([])

  end()
  expect(await call("listNotes")).toMatchObject({ ok: true })
  expect(events).toEqual([
    {
      event: "vaultChanged",
      delta: { added: [], removed: [], changed: [] },
    },
  ])
})

it("opens another vault after the calls that wait for the first", async () => {
  const { call, open, ran, end } = openedVault()
  await open()
  const notes = call("listNotes")
  const second = open()
  const secondNotes = call("listNotes")

  end()
  await notes
  await second
  expect(ran).toEqual(["listNotes"])
  await call("tree")

  end()
  await secondNotes
  expect(ran).toEqual(["listNotes", "listNotes"])
})

it("opens a vault that could not be remembered, and says why it was not", async () => {
  const { call, open, end } = openedVault({
    rememberVault: async () => {
      throw new Error("the disk is full")
    },
  })

  expect(await open()).toEqual({
    ok: true,
    value: expect.stringContaining("the disk is full"),
  })
  expect(await call("tree")).toEqual({ ok: true, value: "tree" })
  end()
})
