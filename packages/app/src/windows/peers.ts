import type { Client, VaultDelta, WindowsHost } from "@rocky/client"

import { inTime } from "../tab-problems.ts"
import { messageOf } from "../tab-state.tsx"
import type { VaultWrites } from "../vault-writes.ts"
import { MAIN, type Moved, type WindowMessage } from "./messages.ts"

/** How long a window may take to save all it has before it counts as stuck. */
const ANSWER_TIMEOUT_MS = 8000

/** The turn of the window `name` as it joins. */
const joining = (name: string) => `join:${name}`

/** The other windows, as one of them sees them. */
export type Peers = ReturnType<typeof windowPeers>

export function windowPeers(host: WindowsHost) {
  const listeners = new Set<(delta: VaultDelta) => void>()
  let told: Promise<void> = Promise.resolve()
  let count = 0
  const newId = () => `${host.name}:${++count}`

  const tell = (message: WindowMessage, to?: string) => host.tell(message, to)
  const ask = (message: WindowMessage, to: string) => host.ask(message, to)

  /** Asks every other window, and fails with what any of them does. */
  async function askAll(message: WindowMessage): Promise<unknown[]> {
    const names = await host.others()
    return Promise.all(names.map((name) => ask(message, name)))
  }

  // Files move in one window at a time. The main one keeps the queue.
  let last: Promise<void> = Promise.resolve()
  const turns = new Map<string, { owner: string; end: () => void }>()
  /** Resolves once those who asked for the turn before `id` are done. */
  function turn(id: string, owner: string): Promise<void> {
    const before = Promise.all([last, ...joins]).then(() => {})
    const over = new Promise<void>((end) => turns.set(id, { owner, end }))
    last = before.then(() => over)
    return before
  }
  // Windows that join, any number at once: files wait for them, as they do for
  // the files that move already.
  const joins = new Set<Promise<void>>()
  function joinTurn(name: string): Promise<void> {
    const over = new Promise<void>((end) =>
      turns.set(joining(name), { owner: name, end }),
    )
    joins.add(over)
    void over.then(() => joins.delete(over))
    return last
  }
  function endTurn(id: string) {
    turns.get(id)?.end()
    turns.delete(id)
  }

  // What another window moves now, until it tells what became of it.
  const moves = new Map<
    string,
    { owner: string; end: (moved: Moved) => void }
  >()

  host.watchClosed((name) => {
    for (const [id, { owner }] of turns) if (owner === name) endTurn(id)
    for (const [id, { owner, end }] of moves)
      if (owner === name) {
        moves.delete(id)
        end({ renames: [], rewritten: [] })
      }
  })

  return {
    host,
    tell,
    ask,
    askAll,
    turn,
    endTurn,
    /** Resolves once no files move, and then none do until `joined`. */
    joinTurn,
    joined: (name: string) => endTurn(joining(name)),
    /** Resolves to what `owner` tells of its move `id`, once it is done. */
    moved: (id: string, owner: string) =>
      new Promise<Moved>((end) => moves.set(id, { owner, end })),
    endMove(id: string, moved: Moved) {
      moves.get(id)?.end(moved)
      moves.delete(id)
    },
    /**
     * Runs `move`, which gives what became of the files at `path`, while the
     * other windows save nothing there. They follow the files as it is done.
     */
    async whileAllMove<T>(
      path: string,
      move: (report: (moved: Moved) => void) => Promise<T>,
    ): Promise<T> {
      const id = newId()
      const own = host.name === MAIN
      await (own ? turn(id, MAIN) : ask({ type: "turn", id }, MAIN))
      let moved: Moved = { renames: [], rewritten: [] }
      try {
        await askAll({ type: "moving", id, path })
        return await move((outcome) => {
          moved = outcome
        })
      } finally {
        tell({ type: "moved", id, ...moved })
        if (own) endTurn(id)
        else tell({ type: "turn-over", id }, MAIN)
      }
    },
    /** Has the others save all they have. Gives why for what they could not. */
    async saveOthers(): Promise<string[]> {
      const names = await host.others()
      const reasons = await Promise.all(
        names.map((name) =>
          inTime(
            ask({ type: "leave" }, name).then(
              (answer) => (answer as string[] | undefined) ?? [],
              (cause: unknown) => [messageOf(cause)],
            ),
            ["Another window does not say whether its edits are saved."],
            ANSWER_TIMEOUT_MS,
          ),
        ),
      )
      return reasons.flat()
    },
    /** Tells the other windows of what is written through `writes`. */
    share: (writes: VaultWrites) =>
      writes.subscribe((delta) => {
        // Another vault was opened, for which none of them is there.
        if (!delta.removed.includes("")) tell({ type: "changed", delta })
      }),
    /** What another window wrote, for what watches the vault once `settled`. */
    changed(delta: VaultDelta, settled: () => Promise<void>) {
      told = told.then(settled).then(() => {
        for (const listener of listeners) listener(delta)
      })
    },
    /** `client`, whose `watchVault` also tells of the other windows' writes. */
    through(client: Client): Client {
      const watched: Partial<Client> = {
        watchVault(onDelta) {
          const stop = client.watchVault?.(onDelta)
          listeners.add(onDelta)
          return () => {
            listeners.delete(onDelta)
            stop?.()
          }
        },
      }
      return Object.assign(Object.create(client) as Client, watched)
    },
  }
}
