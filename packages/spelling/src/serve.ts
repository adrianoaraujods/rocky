import type * as Wasm from "../wasm/rocky_spelling.js"
import type { Dictionary } from "./dictionaries.ts"
import type { Answer, Port, Request, Response } from "./protocol.ts"

/** The files of a dictionary, by which this device keeps it. */
export type DictionaryFiles = { aff: Uint8Array; dic: Uint8Array }

/** Where this device keeps the dictionaries it downloaded, by language. */
export type DictionaryStore = {
  get(language: string): Promise<DictionaryFiles | undefined>
  put(language: string, files: DictionaryFiles): Promise<void>
}

export type SpellingHost = {
  /** Loads `rocky-spelling`; runs once, for the first dictionary. */
  load: () => Promise<Pick<typeof Wasm, "Speller" | "sha256">>
  dictionaries: readonly Dictionary[]
  store: DictionaryStore
  fetch: (url: string) => Promise<globalThis.Response>
}

/** Answers `createSpelling`, whose calls arrive on `port`. */
export function serveSpelling(port: Port, host: SpellingHost): void {
  let loading: ReturnType<SpellingHost["load"]> | undefined
  const spellers = new Map<string, Promise<Wasm.Speller>>()

  async function download(url: string): Promise<Uint8Array> {
    const response = await host.fetch(url).catch(() => {
      throw new Error("there is no connection to where it is")
    })
    if (!response.ok)
      throw new Error(`the server answered with ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }

  async function open(language: string): Promise<Wasm.Speller> {
    const dictionary = host.dictionaries.find(({ id }) => id === language)
    if (!dictionary) throw new Error("this version of Rocky does not have it")
    const { Speller, sha256 } = await (loading ??= host.load())
    const isPinned = ({ aff, dic }: DictionaryFiles) =>
      sha256(aff) === dictionary.aff.sha256 &&
      sha256(dic) === dictionary.dic.sha256
    // Without a place to keep it, it is downloaded again the next time.
    let files = await host.store.get(language).catch(() => undefined)
    if (!files || !isPinned(files)) {
      const [aff, dic] = await Promise.all([
        download(dictionary.aff.url),
        download(dictionary.dic.url),
      ])
      files = { aff, dic }
      if (!isPinned(files))
        throw new Error("what was downloaded is not the file Rocky expects")
      await host.store.put(language, files).catch(() => {})
    }
    const text = new TextDecoder()
    return new Speller(text.decode(files.aff), text.decode(files.dic))
  }

  async function answer(request: Request): Promise<Answer> {
    const { language } = request
    const known = spellers.get(language)
    switch (request.method) {
      case "load": {
        const opening = known ?? open(language)
        spellers.set(language, opening)
        try {
          await opening
        } catch (error) {
          // The next call tries again.
          if (spellers.get(language) === opening) spellers.delete(language)
          throw error
        }
        return {}
      }
      case "unload":
        spellers.delete(language)
        // Its memory is not the garbage collector's to free.
        void known?.then(
          (speller) => speller.free(),
          () => {},
        )
        return {}
      case "check": {
        const speller = await known
        if (!speller) throw new Error("its dictionary is not loaded")
        return { right: request.words.map((word) => speller.has(word)) }
      }
      case "suggest": {
        const speller = await known
        if (!speller) throw new Error("its dictionary is not loaded")
        return { suggestions: speller.suggest(request.word) }
      }
    }
  }

  const reply = (response: Response) => port.postMessage(response)
  port.addEventListener("message", (event: MessageEvent<Request>) => {
    const { id } = event.data
    answer(event.data).then(
      (given) => reply({ id, ok: true, ...given }),
      (error: unknown) =>
        reply({
          id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
    )
  })
  port.start?.()
}
