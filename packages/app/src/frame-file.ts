import {
  type Client,
  ClientError,
  type NoteProperties,
  type Property,
  type PropertyValue,
} from "@rocky/client"

import { sameDrawing, withPropertiesOf } from "./drawing-text.ts"
import { unanswered } from "./missed-changes.ts"
import { type PropertyMove, withMoves } from "./property-moves.ts"

type Files = Pick<
  Client,
  "readFile" | "writeFile" | "writeFileBytes" | "readPluginFile"
>

/** What reads and writes the properties in a drawing's text. */
export type PropertiesHost = Pick<Client, "readProperties" | "writeProperties">

/** The new value of each property changed; one without a value is removed. */
export type PropertyChanges = ReadonlyMap<string, PropertyValue | undefined>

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
   * newer one. "unsaved" when there would be one, but the page there now
   * `holdsEdits`: it stays, with what it knows of the file.
   */
  changedOutside(
    client: Pick<Client, "readFile">,
    holdsEdits?: () => boolean,
  ): Promise<FramePage | "unsaved" | undefined>
  /**
   * The user wants the page's edits, although another changed the file: its next
   * save replaces what is there now.
   */
  saveOver(client: Pick<Client, "readFile">): Promise<void>
  /** The properties of the drawing, as its file has them. */
  properties(
    client: Pick<Client, "readFile"> & PropertiesHost,
  ): Promise<NoteProperties>
  /**
   * Makes the changes to the properties in the file, then the moves. The page keeps what it
   * holds, and its next save keeps them.
   */
  changeProperties(
    client: Pick<Client, "readFile" | "writeFile"> & PropertiesHost,
    changes: PropertyChanges,
    moves?: readonly PropertyMove[],
  ): Promise<void>
}

const nothing = () => {}

const CHANGED = "The file was changed outside this tab"

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array | undefined) =>
  new TextDecoder().decode(bytes)

/**
 * Runs `run`, which reads a file and writes in it, again for as long as the
 * file changes between the two.
 */
async function untilUnchanged(run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (cause) {
    if (!(cause instanceof ClientError && cause.code === "Changed")) throw cause
    await untilUnchanged(run)
  }
}

/**
 * The file a plugin's page has open at `opened`, wherever it goes. Rocky writes
 * the properties of a `drawing` and the page the rest, neither over the other's.
 * `onConflict` is told as a save is refused because another changed the file,
 * and once that is settled.
 */
export function frameFile(
  opened: string,
  drawing = false,
  onConflict: (conflict: boolean) => void = nothing,
): FrameFile {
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

  /** Whether the page read or saved the file as `bytes`, or may have. */
  function isOwn(bytes: Uint8Array): boolean {
    const same = drawing
      ? (one: Uint8Array) => sameDrawing(decode(one), decode(bytes))
      : (one: Uint8Array) => sameText(one, bytes)
    return [...(known ? [known] : []), ...tried].some(same)
  }

  /** What a save replaces. Fails when it is not what the page knows. */
  async function replaced(
    client: Pick<Files, "readFile">,
  ): Promise<Uint8Array | undefined> {
    const there = await client.readFile(at)
    if (there && known && !isOwn(there)) {
      onConflict(true)
      throw new Error(CHANGED)
    }
    onConflict(false)
    return there ?? known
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
      const save = async (bytes: Uint8Array, write: () => Promise<void>) => {
        try {
          await write()
        } catch (cause) {
          if (unanswered(cause)) tried.push(bytes)
          throw cause
        }
        known = bytes
        tried = []
        onConflict(false)
        onWrite?.(at)
      }
      const nextSave = (run: () => Promise<void>) =>
        next(async () => {
          if (count !== current) throw new Error(CHANGED)
          await run()
        })
      return {
        readPluginFile: client.readPluginFile,
        readFile: (path) =>
          path === named
            ? next(async () => {
                const bytes = await client.readFile(at)
                if (count === current) {
                  known = bytes ?? undefined
                  onConflict(false)
                }
                return bytes
              })
            : client.readFile(path),
        async writeFile(path, text) {
          if (path === named)
            return nextSave(() =>
              untilUnchanged(async () => {
                const there = await replaced(client)
                const base = there && decode(there)
                const whole =
                  drawing && base !== undefined
                    ? withPropertiesOf(base, text)
                    : text
                await save(encode(whole), () =>
                  client.writeFile(at, whole, base),
                )
              }),
            )
          await client.writeFile(path, text)
          onWrite?.(path)
        },
        async writeFileBytes(path, bytes) {
          if (path === named)
            return nextSave(() =>
              untilUnchanged(async () => {
                const base = await replaced(client)
                await save(bytes, () => client.writeFileBytes(at, bytes, base))
              }),
            )
          await client.writeFileBytes(path, bytes)
          onWrite?.(path)
        },
      }
    },
    changedOutside: (client, holdsEdits = () => false) =>
      next(async () => {
        if (!known) return undefined
        const bytes = await client.readFile(at)
        if (!bytes || sameText(bytes, known)) return undefined
        const own = isOwn(bytes)
        if (!own && holdsEdits()) return "unsaved"
        known = bytes
        tried = []
        if (own) return undefined
        current += 1
        return { count: current, path: at }
      }),
    saveOver: (client) =>
      next(async () => {
        known = (await client.readFile(at)) ?? known
        tried = []
        onConflict(false)
      }),
    properties: (client) =>
      next(async () =>
        client.readProperties(
          decode((await client.readFile(at)) ?? undefined),
          "drawing",
        ),
      ),
    changeProperties: (client, changes, moves = []) =>
      next(() =>
        untilUnchanged(async () => {
          const bytes = await client.readFile(at)
          if (!bytes) throw new Error("The file is no longer there")
          const text = decode(bytes)
          const { properties } = await client.readProperties(text, "drawing")
          const written = await client.writeProperties(
            text,
            withMoves(withChanges(properties, changes), moves),
            "drawing",
          )
          if (written === text) return
          try {
            await client.writeFile(at, written, text)
          } catch (cause) {
            if (unanswered(cause)) tried.push(encode(written))
            throw cause
          }
          // A drawing that changed as well is still for the page to be told of.
          if (known && sameDrawing(decode(known), text)) known = encode(written)
        }),
      ),
  }
}

/** `properties` with `changes` made: in place, or after the others. */
export function withChanges(
  properties: readonly Property[],
  changes: PropertyChanges,
): Property[] {
  const all = new Map<string, PropertyValue | undefined>(
    properties.map(({ key, value }) => [key, value]),
  )
  for (const [key, value] of changes) all.set(key, value)
  return [...all].flatMap(([key, value]) =>
    value === undefined ? [] : [{ key, value }],
  )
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
