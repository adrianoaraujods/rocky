import type { Calls, Method, Port, Request, Response } from "./protocol.ts"
import { isAtOrIn } from "./paths.ts"
import type {
  CompileResult,
  Engine,
  EngineConfig,
  EngineOptions,
  FileContents,
  FileRequest,
} from "./types.ts"

/**
 * A compile that keeps asking for new files is cut off after this many
 * rounds (an import chain this deep is almost certainly a loop the host
 * keeps answering).
 */
const MAX_REQUEST_ROUNDS = 16

/**
 * Connects to an engine served on the other end of the port `connect` opens
 * (a Web Worker running this package's worker, or a `MessagePort` in tests).
 *
 * When the engine crashes, the call that crashed it rejects, and `connect`
 * opens a new one that gets the configuration and the other pending calls.
 * Files are not sent again: the new engine asks for the ones it needs.
 */
export function createEngine(
  connect: () => Port,
  options: EngineOptions = {},
): Engine {
  let nextId = 0
  let disposed = false
  const pending = new Map<
    number,
    {
      request: Request
      resolve: (value: unknown) => void
      reject: (error: Error) => void
    }
  >()
  /** Everything configured so far, for an engine that replaces a crashed one. */
  let config: Partial<EngineConfig> = {}
  /** How many engines crashed. */
  let crashes = 0
  let port = open()
  /** The notes that asked for each vault file. */
  const readers = new Map<string, Set<string>>()
  /** For each batch of files the host is reading, the paths changed since. */
  const reading = new Set<Set<string>>()

  function open(): Port {
    const opened = connect()
    opened.addEventListener("message", (event: MessageEvent<Response>) => {
      // A crashed engine still answers the calls it had queued.
      if (opened !== port) return
      const response = event.data
      const waiting = pending.get(response.id)
      if (!waiting) return
      pending.delete(response.id)
      if (response.ok) return waiting.resolve(response.value)
      if (response.crashed) restart()
      waiting.reject(new Error(response.error))
    })
    opened.start?.()
    return opened
  }

  function close(): void {
    port.terminate?.()
    port.close?.()
  }

  function restart(): void {
    crashes++
    close()
    port = open()
    port.postMessage({ id: nextId++, method: "configure", args: config })
    for (const { request } of pending.values()) port.postMessage(request)
  }

  function call<M extends Method>(
    method: M,
    args: Calls[M]["args"],
  ): Promise<Calls[M]["result"]> {
    if (disposed) return Promise.reject(new Error("The engine was disposed"))
    const id = nextId++
    return new Promise((resolve, reject) => {
      const request = { id, method, args } as Request
      pending.set(id, {
        request,
        resolve: resolve as (value: unknown) => void,
        reject,
      })
      port.postMessage(request)
    })
  }

  /** Remembers that `note` asked for the vault files among `requests`. */
  function remember(note: string, requests: FileRequest[]): void {
    for (const request of requests) {
      const file = vaultPath(request)
      if (file === undefined) continue
      const notes = readers.get(file) ?? new Set()
      readers.set(file, notes.add(note))
    }
  }

  async function provide(note: string, requests: FileRequest[]): Promise<void> {
    const { readFile } = options
    const files = new Map<FileRequest, FileContents>()
    const changed = new Set<string>()
    reading.add(changed)
    try {
      // A file that changed while it was read may have been read as it was. The
      // engine forgot it before it got there, so nothing would replace it.
      let unread = requests
      while (unread.length > 0) {
        changed.clear()
        await Promise.all(
          unread.map(async (request) =>
            files.set(request, readFile ? await readFile(request) : null),
          ),
        )
        unread = unread.filter((request) => {
          const file = vaultPath(request)
          return file !== undefined && isAtOrIn(file, changed)
        })
      }
    } finally {
      reading.delete(changed)
    }
    // Again, for those forgotten meanwhile: the engine now has them.
    remember(note, requests)
    await call(
      "provide",
      [...files].map(([request, bytes]) => ({ request, bytes })),
    )
  }

  return {
    async compile({ path, text, width, knownFrames }) {
      const args = {
        path,
        text,
        width,
        knownFrames: knownFrames ? [...knownFrames] : [],
      }
      let result = await call("compile", args)
      // A file the host could not provide is asked for again by the next
      // compile. Ask the host once per compile call, then give up on it. An
      // engine that replaced a crashed one has no files, so it may ask again.
      const asked = new Set<string>()
      remember(path, result.requests)
      for (
        let round = 0;
        options.readFile && round < MAX_REQUEST_ROUNDS;
        round++
      ) {
        const fresh = result.requests.filter((request) => {
          const key = `${crashes}:${requestKey(request)}`
          if (asked.has(key)) return false
          asked.add(key)
          return true
        })
        if (fresh.length === 0) break
        await provide(path, fresh)
        result = await call("compile", args)
        remember(path, result.requests)
      }
      const { frames, defs, diagnostics }: CompileResult = result
      return { frames, defs, diagnostics }
    },

    highlight: (note) => call("highlight", note),
    complete: (at) => call("complete", at),
    hover: (at) => call("hover", at),

    async configure(changes) {
      config = { ...config, ...changes }
      await call("configure", changes)
    },

    async invalidate(paths) {
      const changed = new Set(paths)
      for (const batch of reading) for (const path of paths) batch.add(path)
      const notes = new Set<string>()
      for (const [file, asked] of readers) {
        if (!isAtOrIn(file, changed)) continue
        readers.delete(file)
        for (const note of asked) notes.add(note)
      }
      await call("invalidate", paths)
      return [...notes]
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (const { reject } of pending.values())
        reject(new Error("The engine was disposed"))
      pending.clear()
      close()
    },
  }
}

/** The path of the vault file `request` is for, if it is for one. */
function vaultPath(request: FileRequest): string | undefined {
  return request.kind === "source" || request.kind === "file"
    ? request.path
    : undefined
}

function requestKey(request: FileRequest): string {
  switch (request.kind) {
    case "package":
      return `package:${request.spec}`
    case "font":
      return `font:${request.family}`
    default:
      return `${request.kind}:${request.path}`
  }
}
