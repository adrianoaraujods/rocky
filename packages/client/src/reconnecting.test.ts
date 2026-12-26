// The connection a server vault's changes come over: what it does when it is
// lost, and that nothing is missed without a word.

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createHttpClient, type HttpClient } from "./http.ts"
import type { VaultDelta } from "./types.ts"

class FakeSocket extends EventTarget {
  static all: FakeSocket[] = []
  closed = false
  constructor() {
    super()
    FakeSocket.all.push(this)
  }
  close() {
    this.closed = true
  }
  opens() {
    this.dispatchEvent(new Event("open"))
  }
  /** The server, or the network, ends it. */
  ends() {
    this.dispatchEvent(new Event("close"))
  }
  says(data: string) {
    this.dispatchEvent(new MessageEvent("message", { data }))
  }
}

const EVERYTHING = { added: [], removed: [], changed: [""] }

let page: EventTarget & { visibilityState: string }
let signedIn: boolean
/** Whether the server answers at all. */
let reachable: boolean
/** Answers whether the browser is signed in. */
let session: () => Promise<Response>
let client: HttpClient
let deltas: VaultDelta[]
let connection: boolean[]
let signedOut: number
/** Answers a call to the vault. */
let answer: (url: string, signal: AbortSignal) => Promise<Response>

const sockets = () => FakeSocket.all
const last = () => {
  const socket = FakeSocket.all.at(-1)
  if (!socket) throw new Error("no connection was opened")
  return socket
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.all = []
  signedIn = true
  reachable = true
  signedOut = 0
  deltas = []
  connection = []
  answer = async () => new Response("null")
  session = async () => {
    if (!reachable) throw new TypeError("Failed to fetch")
    return Response.json({ signedIn })
  }
  page = Object.assign(new EventTarget(), { visibilityState: "visible" })
  vi.stubGlobal("WebSocket", FakeSocket)
  vi.stubGlobal("document", page)
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      location: { href: "https://notes.example/" },
    }),
  )
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!url.endsWith("/session"))
      return answer(url, init.signal as AbortSignal)
    return session()
  })
  client = createHttpClient({ onSignedOut: () => signedOut++ })
  client.watchConnection?.((connected) => connection.push(connected))
})

afterEach(() => {
  client.dispose()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** What the server says to a call of a browser that is not signed in. */
const refused = () =>
  Response.json(
    { code: "Unauthorized", message: "Sign in first" },
    { status: 401 },
  )

/** An answer that comes, or fails to, when the test says so. */
function lateAnswer() {
  let resolve!: (response: Response) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<Response>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const watch = () => client.watchVault?.((delta) => deltas.push(delta))

it("opens again after a close, and says that anything may have changed", async () => {
  watch()
  last().opens()
  expect(connection).toEqual([true])
  expect(deltas).toEqual([])

  last().ends()
  expect(connection).toEqual([true, false])
  await vi.advanceTimersByTimeAsync(500)
  expect(sockets()).toHaveLength(2)
  last().opens()

  expect(connection).toEqual([true, false, true])
  expect(deltas).toEqual([EVERYTHING])
  last().says(JSON.stringify({ added: ["A.typ"], removed: [], changed: [] }))
  expect(deltas.at(-1)?.added).toEqual(["A.typ"])
})

it("waits twice as long after each failure, up to half a minute", async () => {
  watch()
  const waits: number[] = []
  for (let tries = 0; tries < 9; tries++) {
    const before = sockets().length
    last().ends()
    let waited = 0
    while (sockets().length === before) {
      await vi.advanceTimersByTimeAsync(500)
      waited += 500
    }
    waits.push(waited)
  }
  expect(waits).toEqual([
    500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000,
  ])
  // Told once, though it was never there.
  expect(connection).toEqual([false])
})

it("opens at once when the browser is online or the page is shown", async () => {
  watch()
  for (let tries = 0; tries < 6; tries++) {
    last().ends()
    await vi.advanceTimersByTimeAsync(500 * 2 ** tries)
  }
  last().ends()
  const before = sockets().length
  window.dispatchEvent(new Event("online"))
  expect(sockets()).toHaveLength(before + 1)

  last().ends()
  page.visibilityState = "hidden"
  page.dispatchEvent(new Event("visibilitychange"))
  expect(sockets()).toHaveLength(before + 1)
  page.visibilityState = "visible"
  page.dispatchEvent(new Event("visibilitychange"))
  expect(sockets()).toHaveLength(before + 2)
})

it("keeps one that beats, and replaces one that went silent", async () => {
  watch()
  const first = last()
  first.opens()
  for (let beats = 0; beats < 10; beats++) {
    await vi.advanceTimersByTimeAsync(20_000)
    first.says("beat")
  }
  page.dispatchEvent(new Event("visibilitychange"))
  expect(sockets()).toHaveLength(1)
  expect(deltas).toEqual([])

  await vi.advanceTimersByTimeAsync(60_000)
  expect(first.closed).toBe(true)
  expect(sockets()).toHaveLength(2)
  // What the old one still says is not heard.
  first.ends()
  expect(sockets()).toHaveLength(2)
})

it("a call the server does not answer fails, and so does the connection", async () => {
  watch()
  last().opens()
  reachable = false
  answer = async () => {
    throw new TypeError("Failed to fetch")
  }
  await expect(client.writeNote("A.typ", "text")).rejects.toMatchObject({
    code: "Unreachable",
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(connection).toEqual([true, false])
})

it.each([502, 503, 504])(
  "a call that a proxy answers with %i fails alone, when others get there",
  async (status) => {
    watch()
    last().opens()
    answer = async () => new Response("Bad gateway", { status })
    await expect(client.tree()).rejects.toMatchObject({ code: "Unreachable" })
    await vi.advanceTimersByTimeAsync(0)
    expect(connection).toEqual([true])
  },
)

it("a call that a lost network left hanging does not hold up the next", async () => {
  watch()
  last().opens()
  answer = (_url, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason))
    })
  const written = client.writeNote("A.typ", "text").catch((cause) => cause)
  await vi.advanceTimersByTimeAsync(0)
  answer = async () => Response.json("= A")
  window.dispatchEvent(new Event("online"))

  expect(await written).toMatchObject({ code: "Unreachable" })
  await expect(client.readNote("A.typ")).resolves.toBe("= A")
})

it("asks for a sign-in when that is why it is refused, and goes on after it", async () => {
  watch()
  last().opens()
  last().ends()
  signedIn = false
  await vi.advanceTimersByTimeAsync(500)
  last().ends()
  await vi.advanceTimersByTimeAsync(0)
  expect(signedOut).toBe(1)

  const before = sockets().length
  client.reconnect()
  expect(sockets()).toHaveLength(before + 1)
  last().opens()
  expect(deltas).toEqual([EVERYTHING])
})

it("what a call from before signing in is answered late does not end the new session", async () => {
  watch()
  last().opens()
  const late = lateAnswer()
  answer = () => late.promise
  const written = client.writeNote("A.typ", "text").catch((cause) => cause)
  await vi.advanceTimersByTimeAsync(0)
  client.reconnect()
  late.resolve(refused())
  // It was not written: whoever asked still has to know.
  expect(await written).toMatchObject({ message: "Sign in first" })
  expect(signedOut).toBe(0)

  // One made since does tell that the session ended.
  answer = async () => refused()
  signedIn = false
  await expect(client.tree()).rejects.toThrow("Sign in first")
  await vi.advanceTimersByTimeAsync(0)
  expect(signedOut).toBe(1)
})

it("a call refused though another tab signed in since has all read again", async () => {
  watch()
  last().opens()
  answer = async () => refused()
  await expect(client.tree()).rejects.toThrow("Sign in first")
  await vi.advanceTimersByTimeAsync(0)
  expect(signedOut).toBe(0)
  expect(sockets()).toHaveLength(2)
  last().opens()
  expect(deltas).toEqual([EVERYTHING])
})

it("whether one was signed in, asked before signing in, does not end the new session", async () => {
  watch()
  const answers: ((signedIn: boolean) => void)[] = []
  session = () =>
    new Promise((resolve) => {
      answers.push((yes) => resolve(Response.json({ signedIn: yes })))
    })
  last().ends()
  client.reconnect()
  answers[0]?.(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(signedOut).toBe(0)

  // One asked since does.
  last().ends()
  answers[1]?.(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(signedOut).toBe(1)
})

it("a server found unreachable before signing in does not end the new connection", async () => {
  watch()
  last().opens()
  const late = lateAnswer()
  session = () => late.promise
  answer = async () => {
    throw new TypeError("Failed to fetch")
  }
  await expect(client.tree()).rejects.toMatchObject({ code: "Unreachable" })
  client.reconnect()
  last().opens()
  late.reject(new TypeError("Failed to fetch"))
  await vi.advanceTimersByTimeAsync(0)
  expect(connection).toEqual([true, false, true])
})

it("closes once nobody watches, and stays closed", async () => {
  const stop = watch()
  last().opens()
  // One that takes the place of another does not close it.
  stop?.()
  const stopNext = watch()
  await vi.advanceTimersByTimeAsync(0)
  expect(last().closed).toBe(false)

  stopNext?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(last().closed).toBe(true)
  window.dispatchEvent(new Event("online"))
  page.dispatchEvent(new Event("visibilitychange"))
  await vi.advanceTimersByTimeAsync(120_000)
  expect(sockets()).toHaveLength(1)
  client.reconnect()
  expect(sockets()).toHaveLength(1)
})

it("a vault is open once its changes are followed", async () => {
  watch()
  const done = vi.fn<() => void>()
  void client.openVault({ kind: "server", name: "Notes" }).then(done)
  await vi.advanceTimersByTimeAsync(100)
  expect(done).not.toHaveBeenCalled()
  last().opens()
  await vi.advanceTimersByTimeAsync(0)
  expect(done).toHaveBeenCalled()
})

it("says that anything may have changed when it is there only after the vault is", async () => {
  watch()
  const opened = client.openVault({ kind: "server", name: "Notes" })
  await vi.advanceTimersByTimeAsync(3000)
  await opened
  last().opens()
  expect(deltas).toEqual([EVERYTHING])
})
