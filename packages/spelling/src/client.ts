import type { Dictionary } from "./dictionaries.ts"
import type { Port, Request, Response } from "./protocol.ts"

/** How far a chosen language is; `problem` says why it cannot be checked. */
export type LanguageState = {
  id: string
  state: "loading" | "ready" | "failed"
  problem?: string
}

/** Checks words in the languages chosen; a word is right when one has it. */
export type Spelling = {
  /** The languages there are dictionaries for. */
  languages: readonly Pick<
    Dictionary,
    "id" | "name" | "licence" | "source" | "megabytes"
  >[]
  /** Checks in these languages from now on, and downloads what is missing. */
  choose(languages: readonly string[]): void
  /** The chosen languages; the same array until something changes. */
  chosen(): readonly LanguageState[]
  /** Tries again to get the dictionaries that failed. */
  retry(): void
  /** Called as the chosen languages, or how far they are, change. */
  subscribe(listener: () => void): () => void
  /**
   * Whether words can be called wrong: some languages are chosen, and all of
   * them are ready. Without one of them, all its words would be wrong.
   */
  isReady(): boolean
  /** Whether no chosen language has `word`; undefined until it was checked. */
  isWrong(word: string): boolean | undefined
  /** Looks `words` up in the chosen languages, for `isWrong`. */
  check(words: readonly string[]): Promise<void>
}

type Chosen = LanguageState & {
  /** Whether the dictionary has each word that was looked up. */
  readonly right: Map<string, boolean>
}

/** Checks spelling with what answers on the port that `connect` opens. */
export function createSpelling(
  connect: () => Port,
  languages: Spelling["languages"],
): Spelling {
  let port: Port | undefined
  let nextId = 0
  const pending = new Map<
    number,
    { resolve: (right?: boolean[]) => void; reject: (error: Error) => void }
  >()
  const listeners = new Set<() => void>()
  let chosen: Chosen[] = []
  let shown: readonly LanguageState[] = []

  function open(): Port {
    const opened = connect()
    opened.addEventListener("message", (event: MessageEvent<Response>) => {
      const response = event.data
      const waiting = pending.get(response.id)
      pending.delete(response.id)
      if (response.ok) waiting?.resolve(response.right)
      else waiting?.reject(new Error(response.error))
    })
    opened.start?.()
    return opened
  }

  type Call = Request extends infer R
    ? R extends Request
      ? Omit<R, "id">
      : never
    : never
  function call(request: Call): Promise<boolean[] | undefined> {
    const id = nextId++
    port ??= open()
    port.postMessage({ ...request, id })
    return new Promise((resolve, reject) =>
      pending.set(id, { resolve, reject }),
    )
  }

  function changed() {
    shown = chosen.map(({ id, state, problem }) => ({ id, state, problem }))
    for (const listener of listeners) listener()
  }

  /** Takes in how a language does, unless it was turned off meanwhile. */
  function settle(language: Chosen, state: Chosen["state"], cause?: unknown) {
    if (!chosen.includes(language)) return
    language.state = state
    language.problem = cause instanceof Error ? cause.message : undefined
    changed()
  }

  function load(language: Chosen) {
    language.state = "loading"
    language.problem = undefined
    call({ method: "load", language: language.id }).then(
      () => settle(language, "ready"),
      (cause: unknown) => settle(language, "failed", cause),
    )
  }

  const isReady = () =>
    chosen.length > 0 && chosen.every(({ state }) => state === "ready")

  return {
    languages,
    choose(ids) {
      const wanted = [...new Set(ids)]
      if (wanted.join("\n") === chosen.map(({ id }) => id).join("\n")) return
      const before = chosen
      chosen = wanted.map(
        (id) =>
          before.find((language) => language.id === id) ?? {
            id,
            state: "loading",
            right: new Map(),
          },
      )
      for (const language of before)
        if (!chosen.includes(language))
          call({ method: "unload", language: language.id }).catch(() => {})
      for (const language of chosen)
        if (!before.includes(language)) load(language)
      changed()
    },
    chosen: () => shown,
    retry() {
      const failed = chosen.filter(({ state }) => state === "failed")
      if (failed.length === 0) return
      for (const language of failed) load(language)
      changed()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    isReady,
    isWrong(word) {
      if (!isReady()) return undefined
      const answers = chosen.map(({ right }) => right.get(word))
      if (answers.includes(true)) return false
      return answers.includes(undefined) ? undefined : true
    },
    async check(words) {
      await Promise.all(
        chosen.map(async (language) => {
          const unknown = words.filter((word) => !language.right.has(word))
          if (language.state !== "ready" || unknown.length === 0) return
          try {
            const right = await call({
              method: "check",
              language: language.id,
              words: unknown,
            })
            for (const [index, word] of unknown.entries())
              language.right.set(word, right?.[index] ?? true)
          } catch (cause) {
            settle(language, "failed", cause)
          }
        }),
      )
    },
  }
}
