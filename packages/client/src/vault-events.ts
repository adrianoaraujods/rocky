/**
 * The connection the server sends its vault's changes over: the WebSocket at
 * `GET /api/vault/events` (`apps/server/src/watch.rs`; keep the two in step).
 * While it is wanted it is opened again whenever it is lost.
 */
import type { VaultDelta } from "./types.ts"

/** How often a connection is looked at, for one that went dead unnoticed. */
const CHECK_MS = 5_000
/**
 * How long the server may be silent. It sends a beat every 20 seconds, as a
 * browser is not told of a connection that a sleep or a lost network ended.
 */
const SILENCE_MS = 50_000
/** How long opening one may take. */
const OPENING_MS = 15_000
/** The wait before the second try at opening it, which each failure doubles. */
export const FIRST_DELAY_MS = 500
export const MAX_DELAY_MS = 30_000
/** One that lasted as long as this was a good one: the waits start over. */
const GOOD_MS = 30_000
/** How long opening a vault may wait for it. */
const SETTLE_MS = 3_000

export type VaultEvents = {
  /** Opens the connection, and keeps it open until `stop`. */
  start(): void
  stop(): void
  /** Opens it anew at once, as after signing in. */
  reopen(): void
  /** The server does not answer, so this did not stay either. */
  lost(): void
  /**
   * Done once the first try has ended, well or not: from then on, no change is
   * missed without a word.
   */
  settled(): Promise<void>
}

export type VaultEventsOptions = {
  url: () => URL
  onDelta(delta: VaultDelta): void
  /** The connection is there, or not (any more); only told as it changes. */
  onConnection(connected: boolean): void
  /** The network went away under the connection: calls under way are dead too. */
  onDead(): void
  /** Runs after a try that failed; a browser does not say why it did. */
  onRefused(): void
}

type Connection = {
  socket: WebSocket
  /** When it began to open, or was last heard. */
  heard: number
  openedAt?: number
}

const nothing = () => {}

export function vaultEvents({
  url,
  onDelta,
  onConnection,
  onDead,
  onRefused,
}: VaultEventsOptions): VaultEvents {
  let wanted = false
  let current: Connection | undefined
  let connected: boolean | undefined
  let failures = 0
  // Whether changes may have been missed since the vault was first read.
  let missed = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let checks: ReturnType<typeof setInterval> | undefined
  let settle = nothing
  let settling: Promise<void> = Promise.resolve()

  function tell(next: boolean) {
    if (connected === next) return
    connected = next
    onConnection(next)
  }

  function open() {
    clearTimeout(retry)
    retry = undefined
    const socket = new WebSocket(url())
    const connection: Connection = { socket, heard: Date.now() }
    current = connection
    socket.addEventListener("open", () => {
      if (current !== connection) return
      connection.heard = connection.openedAt = Date.now()
      settle()
      tell(true)
      if (!missed) return
      missed = false
      onDelta({ added: [], removed: [], changed: [""] })
    })
    socket.addEventListener("message", ({ data }) => {
      if (current !== connection) return
      connection.heard = Date.now()
      if (typeof data !== "string") return
      let delta: VaultDelta
      try {
        delta = JSON.parse(data) as VaultDelta
      } catch {
        // A beat: it only says that the connection is there.
        return
      }
      onDelta(delta)
    })
    socket.addEventListener("close", () => {
      if (current === connection) drop(connection)
    })
  }

  /** Lets `connection` go, and tries again after a while, or at once. */
  function drop({ socket, openedAt }: Connection, atOnce = false) {
    current = undefined
    socket.close()
    missed = true
    if (atOnce || (openedAt && Date.now() - openedAt >= GOOD_MS)) failures = 0
    if (atOnce) open()
    else {
      const delay = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** failures)
      failures += 1
      retry = setTimeout(open, delay)
    }
    settle()
    tell(false)
    if (openedAt === undefined && !atOnce) onRefused()
  }

  /** Drops the connection when nothing says that it is still there. */
  function check(silence = SILENCE_MS) {
    if (!current) return
    const limit = current.openedAt === undefined ? OPENING_MS : silence
    if (Date.now() - current.heard <= limit) return
    onDead()
    drop(current, true)
  }

  function reopen() {
    if (!wanted) return
    if (current) drop(current, true)
    else {
      failures = 0
      open()
    }
  }

  const online = () => {
    // One from before the network went may look open for minutes yet.
    if (current) onDead()
    reopen()
  }
  const shown = () => {
    if (document.visibilityState !== "visible") return
    if (current) check(SILENCE_MS / 2)
    else reopen()
  }

  return {
    start() {
      if (wanted) return
      wanted = true
      settling = new Promise((resolve) => {
        settle = resolve
      })
      window.addEventListener("online", online)
      document.addEventListener("visibilitychange", shown)
      checks = setInterval(check, CHECK_MS)
      open()
    },
    stop() {
      if (!wanted) return
      wanted = false
      window.removeEventListener("online", online)
      document.removeEventListener("visibilitychange", shown)
      clearInterval(checks)
      clearTimeout(retry)
      const connection = current
      current = undefined
      connection?.socket.close()
      connected = undefined
      failures = 0
      missed = false
      settle()
    },
    reopen,
    lost() {
      if (current?.openedAt !== undefined) drop(current)
    },
    async settled() {
      const late = new Promise<void>((resolve) =>
        setTimeout(resolve, SETTLE_MS),
      )
      await Promise.race([settling, late])
      // What changes until it is there goes unheard.
      if (wanted && current?.openedAt === undefined) missed = true
    },
  }
}
