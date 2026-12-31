/** Messages between `createSpelling` and `serveSpelling`, in the worker. */
export type Request =
  | { id: number; method: "load" | "unload"; language: string }
  | { id: number; method: "check"; language: string; words: string[] }

export type Response =
  /** `right` answers `check`: whether the dictionary has each word. */
  | { id: number; ok: true; right?: boolean[] }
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
