/** Messages between `createSpelling` and `serveSpelling`, in the worker. */
export type Request =
  | { id: number; method: "load" | "unload"; language: string }
  | { id: number; method: "check"; language: string; words: string[] }
  | { id: number; method: "suggest"; language: string; word: string }

export type Answer = {
  /** Answers `check`: whether the dictionary has each word. */
  right?: boolean[]
  /** Answers `suggest`: what may have been meant. */
  suggestions?: string[]
}

export type Response =
  | ({ id: number; ok: true } & Answer)
  | { id: number; ok: false; error: string }

/** The part of `MessagePort` and `Worker` both sides use. */
export type Port = {
  postMessage(message: unknown): void
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void
  start?(): void
}
