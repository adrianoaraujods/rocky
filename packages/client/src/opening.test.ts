// A vault just opened on the Worker transport: its files are listed, and its
// notes are read while the calls that do not need them are answered.

import { expect, it } from "vitest"

import type { Port } from "./protocol.ts"
import { serveVault, type ServeOptions } from "./serve.ts"

/** Serves a vault whose first sweep ends when the test says so. */
function openedVault() {
  const ran: string[] = []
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
  }
  let receive: ((event: MessageEvent) => void) | undefined
  const waiting = new Map<number, (answer: unknown) => void>()
  const port: Port = {
    postMessage: (message) => {
      const { id, ...answer } = message as { id: number }
      waiting.get(id)?.(answer)
    },
    addEventListener: (_type, listener) => {
      receive = listener
    },
  }
  serveVault(port, {
    load: async () => ({ Vault: { open: async () => vault } }),
    openStorage: async () => ({}),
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
  return { call, open, ran, end }
}

it("answers what needs no index before the notes are read", async () => {
  const { call, open, ran, end } = openedVault()
  await open()
  const notes = call("listNotes")

  expect(await call("tree")).toEqual({ ok: true, value: "tree" })
  expect(await call("readNote", "A.md")).toMatchObject({ ok: true })
  expect(await call("writeNote", "A.md", "a")).toMatchObject({ ok: true })
  expect(ran).toEqual(["readNote A.md", "writeNote A.md a"])

  end()
  expect(await notes).toMatchObject({ ok: true })
  expect(ran.at(-1)).toBe("listNotes")
})

it("never lets a save overtake a rename that waits", async () => {
  const { call, open, ran, end } = openedVault()
  await open()
  const calls = [
    call("writeNote", "A.md", "a"),
    call("rename", "A.md", "B"),
    call("writeNote", "B.md", "b"),
  ]
  await calls[0]
  await call("tree")
  expect(ran).toEqual(["writeNote A.md a"])

  end()
  await Promise.all(calls)
  expect(ran).toEqual(["writeNote A.md a", "rename A.md B", "writeNote B.md b"])
})

it("fails the calls that waited when the notes cannot be read", async () => {
  const { call, open, ran, end } = openedVault()
  await open()
  const notes = call("listNotes")
  await call("tree")

  end(new Error("offline"))
  expect(await notes).toMatchObject({
    ok: false,
    error: { message: "offline" },
  })
  expect(ran).toEqual([])
  expect(await call("tree")).toMatchObject({ ok: true })
})

it("opens another vault after the calls that wait for the first", async () => {
  const { call, open, ran, end } = openedVault()
  await open()
  const notes = call("listNotes")
  const second = open()
  const secondNotes = call("listNotes")
  await call("tree")

  end()
  await notes
  await second
  expect(ran).toEqual(["listNotes"])
  await call("tree")

  end()
  await secondNotes
  expect(ran).toEqual(["listNotes", "listNotes"])
})
