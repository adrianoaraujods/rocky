import { type Client, ClientError } from "@rocky/client"

/**
 * Keeps what an open tab holds from being saved over what changed on a server
 * while it could not be reached: such changes were missed, so nothing is
 * written until all that shows was read again.
 */
export type MissedChanges = {
  /** The server is away: what changes there is missed from now on. */
  away(): void
  /** All that was missed has been read. */
  caughtUp(): void
  /** Whether something may have been missed. */
  any(): boolean
  /**
   * Whether `text` was written in the file at `path` by a save that got no
   * answer: what the file has is then no change made elsewhere.
   */
  ownSave(path: string, text: string): boolean
  /** `client`, refusing to write in files while something is missed. */
  through(client: Client): Client
}

export function missedChanges(): MissedChanges {
  let missed = false
  const unanswered = new Map<string, Set<string>>()

  function refuseIfMissed() {
    if (missed)
      throw new ClientError("Unreachable", "The server is unreachable")
  }

  async function write(path: string, text: string, run: () => Promise<void>) {
    refuseIfMissed()
    try {
      await run()
    } catch (cause) {
      if (cause instanceof ClientError && cause.code === "Unreachable") {
        const texts = unanswered.get(path) ?? new Set()
        unanswered.set(path, texts.add(text))
      }
      throw cause
    }
  }

  return {
    away() {
      missed = true
    },
    caughtUp() {
      missed = false
      unanswered.clear()
    },
    any: () => missed,
    ownSave: (path, text) => unanswered.get(path)?.has(text) ?? false,
    through(client) {
      const writes: Partial<Client> = {
        writeNote: (path, text) =>
          write(path, text, () => client.writeNote(path, text)),
        writeFile: (path, text) =>
          write(path, text, () => client.writeFile(path, text)),
        async writeFileBytes(path, bytes) {
          refuseIfMissed()
          await client.writeFileBytes(path, bytes)
        },
      }
      return Object.assign(Object.create(client) as Client, writes)
    },
  }
}
