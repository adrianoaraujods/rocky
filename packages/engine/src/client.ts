import type { Calls, Method, Port, ProvidedFile, Response } from "./protocol.ts"
import type {
  CompileResult,
  Engine,
  EngineOptions,
  FileRequest,
} from "./types.ts"

/**
 * A compile that keeps asking for new files is cut off after this many
 * rounds (an import chain this deep is almost certainly a loop the host
 * keeps answering).
 */
const MAX_REQUEST_ROUNDS = 16

/**
 * Connects to an engine served on the other end of `port` (a Web Worker
 * running this package's worker, or a `MessagePort` in tests).
 */
export function createEngine(port: Port, options: EngineOptions = {}): Engine {
  let nextId = 0
  let disposed = false
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()

  port.addEventListener("message", (event: MessageEvent<Response>) => {
    const response = event.data
    const waiting = pending.get(response.id)
    if (!waiting) return
    pending.delete(response.id)
    if (response.ok) waiting.resolve(response.value)
    else waiting.reject(new Error(response.error))
  })
  port.start?.()

  function call<M extends Method>(
    method: M,
    args: Calls[M]["args"],
  ): Promise<Calls[M]["result"]> {
    if (disposed) return Promise.reject(new Error("The engine was disposed"))
    const id = nextId++
    return new Promise((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      })
      port.postMessage({ id, method, args })
    })
  }

  async function provide(requests: FileRequest[]): Promise<void> {
    const readFile = options.readFile
    const files: ProvidedFile[] = await Promise.all(
      requests.map(async (request) => ({
        request,
        bytes: readFile ? await readFile(request) : null,
      })),
    )
    await call("provide", files)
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
      for (
        let round = 0;
        result.requests.length > 0 &&
        options.readFile &&
        round < MAX_REQUEST_ROUNDS;
        round++
      ) {
        await provide(result.requests)
        result = await call("compile", args)
      }
      const { frames, defs, diagnostics }: CompileResult = result
      return { frames, defs, diagnostics }
    },

    async configure(config) {
      await call("configure", config)
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (const { reject } of pending.values())
        reject(new Error("The engine was disposed"))
      pending.clear()
      port.terminate?.()
      port.close?.()
    },
  }
}
