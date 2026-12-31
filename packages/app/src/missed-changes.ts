import { type Client, ClientError } from "@rocky/client"

/** A write that was refused, so that it cannot have reached the server. */
export class NotSentError extends ClientError {
  constructor(message = "The server is unreachable") {
    super("Unreachable", message)
  }
}

/** Whether `cause` leaves open if the write it ended was done all the same. */
export function unanswered(cause: unknown): boolean {
  return (
    cause instanceof ClientError &&
    cause.code === "Unreachable" &&
    !(cause instanceof NotSentError)
  )
}

/**
 * Keeps what an open tab holds from being saved over what changed on a server
 * while it could not be reached: such changes were missed, so nothing is
 * written until all that shows was read again.
 */
export type MissedChanges = {
  /** The server is away: what changes there is missed from now on. */
  away(): void
  /** All that was missed has been read, but for the files `unread`. */
  caughtUp(unread?: Iterable<string>): void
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
  let unread: ReadonlySet<string> = new Set()
  const tried = new Map<string, Set<string>>()

  function refuseIfMissed(path: string) {
    if (missed) throw new NotSentError()
    if (unread.has(path))
      throw new NotSentError(
        "The file may have changed on the server, and could not be read again",
      )
  }

  async function write(path: string, text: string, run: () => Promise<void>) {
    refuseIfMissed(path)
    try {
      await run()
      tried.delete(path)
    } catch (cause) {
      if (unanswered(cause)) {
        const texts = tried.get(path) ?? new Set()
        tried.set(path, texts.add(text))
      }
      throw cause
    }
  }

  return {
    away() {
      missed = true
    },
    caughtUp(left = []) {
      missed = false
      unread = new Set(left)
      tried.clear()
    },
    any: () => missed || unread.size > 0,
    ownSave: (path, text) => tried.get(path)?.has(text) ?? false,
    through(client) {
      const writes: Partial<Client> = {
        writeNote: (path, text, base) =>
          write(path, text, () => client.writeNote(path, text, base)),
        writeFile: (path, text, base) =>
          write(path, text, () => client.writeFile(path, text, base)),
        async writeFileBytes(path, bytes, base) {
          refuseIfMissed(path)
          await client.writeFileBytes(path, bytes, base)
        },
      }
      return Object.assign(Object.create(client) as Client, writes)
    },
  }
}
