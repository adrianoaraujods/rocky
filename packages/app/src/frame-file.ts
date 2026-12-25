import type { Client } from "@rocky/client"

import { unanswered } from "./missed-changes.ts"

type Files = Pick<
  Client,
  "readFile" | "writeFile" | "writeFileBytes" | "readPluginFile"
>

/** What the app asks of the file a plugin's page shows. */
export type OpenFrameFile = {
  /** Where the file is now. */
  path(): string
  /**
   * Has the page's reads and saves wait until `release`, for the time files
   * move. Resolves once those under way are done.
   */
  hold(): Promise<void>
  release(): void
  /** The file is now at `path`; the page may go on using the old one. */
  moveTo(path: string): void
}

/** One opening of the page: a file that changed is shown by the next one. */
export type FramePage = {
  count: number
  /** Where the file was as the page opened: the path the page knows. */
  path: string
}

export type FrameFile = OpenFrameFile & {
  /** The vault as `page` sees it, with its file wherever that is now. */
  forPage(
    page: FramePage,
    client: Files,
    onWrite?: (path: string) => void,
  ): Files
  /**
   * The page to open when the file is no longer as the one there now read or
   * saved it. That one saves nothing more: it would put its old copy over the
   * newer one.
   */
  changedOutside(
    client: Pick<Client, "readFile">,
  ): Promise<FramePage | undefined>
}

const nothing = () => {}

/** The file a plugin's page has open at `opened`, wherever it goes. */
export function frameFile(opened: string): FrameFile {
  let at = opened
  // The bytes the page last read or saved.
  let known: Uint8Array | undefined
  // What it may hold too: saves of the page that got no answer.
  let tried: Uint8Array[] = []
  let current = 0
  let letGo: () => void = nothing
  // One thing at a time, so that `known` is what the file holds.
  let queue: Promise<unknown> = Promise.resolve()
  function next<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run)
    queue = result.catch(() => {})
    return result
  }

  return {
    path: () => at,
    hold: () =>
      new Promise((reached) => {
        void next(() => {
          reached()
          return new Promise<void>((resolve) => {
            letGo = resolve
          })
        })
      }),
    release: () => letGo(),
    moveTo(path) {
      at = path
    },
    forPage({ count, path: named }, client, onWrite) {
      const save = (bytes: Uint8Array, write: () => Promise<void>) =>
        next(async () => {
          if (count !== current)
            throw new Error("The file was changed outside this tab")
          try {
            await write()
          } catch (cause) {
            if (unanswered(cause)) tried.push(bytes)
            throw cause
          }
          known = bytes
          tried = []
          onWrite?.(at)
        })
      return {
        readPluginFile: client.readPluginFile,
        readFile: (path) =>
          path === named
            ? next(async () => {
                const bytes = await client.readFile(at)
                if (count === current) known = bytes ?? undefined
                return bytes
              })
            : client.readFile(path),
        async writeFile(path, text) {
          if (path === named)
            return save(new TextEncoder().encode(text), () =>
              client.writeFile(at, text),
            )
          await client.writeFile(path, text)
          onWrite?.(path)
        },
        async writeFileBytes(path, bytes) {
          if (path === named)
            return save(bytes, () => client.writeFileBytes(at, bytes))
          await client.writeFileBytes(path, bytes)
          onWrite?.(path)
        },
      }
    },
    changedOutside: (client) =>
      next(async () => {
        if (!known) return undefined
        const bytes = await client.readFile(at)
        if (!bytes || sameText(bytes, known)) return undefined
        known = bytes
        const own = tried.some((one) => sameText(one, bytes))
        tried = []
        if (own) return undefined
        current += 1
        return { count: current, path: at }
      }),
  }
}

const MARK = [0xef, 0xbb, 0xbf]

function textStart(bytes: Uint8Array): number {
  return MARK.every((byte, at) => bytes[at] === byte) ? MARK.length : 0
}

/** Whether two files are the same, but for a byte order mark: saves keep it. */
function sameText(a: Uint8Array, b: Uint8Array): boolean {
  const [i, j] = [textStart(a), textStart(b)]
  if (a.length - i !== b.length - j) return false
  for (let at = a.length - i - 1; at >= 0; at--)
    if (a[i + at] !== b[j + at]) return false
  return true
}
