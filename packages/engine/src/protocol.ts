/**
 * Messages between `createEngine` (the app's side) and `serveEngine` (the
 * worker's side). Internal to this package.
 */
import type {
  CompileResult,
  Completions,
  EngineConfig,
  FileContents,
  FileRequest,
  Highlight,
  HoverDoc,
  NotePosition,
  NoteText,
  PdfError,
  TextSpan,
} from "./types.ts"

/** A file the host fetched in answer to a `FileRequest`. */
export type ProvidedFile = {
  request: FileRequest
  /** `null` when the file does not exist. */
  bytes: FileContents
}

export type Calls = {
  compile: {
    args: {
      path: string
      text: string
      width: number
      knownFrames: number[]
    }
    result: CompileResult & {
      requests: FileRequest[]
      /** The vault files the compile read or looked for. */
      files: string[]
    }
  }
  highlight: { args: NoteText; result: Highlight[] }
  prose: { args: NoteText; result: TextSpan[] }
  complete: {
    args: NotePosition & { explicit: boolean }
    result: Completions | null
  }
  hover: { args: NotePosition & { side: -1 | 1 }; result: HoverDoc | null }
  renderPdf: {
    args: NoteText
    result: {
      /** `null` when there are errors. */
      pdf: Uint8Array | null
      errors: PdfError[]
      requests: FileRequest[]
    }
  }
  configure: { args: Partial<EngineConfig>; result: undefined }
  provide: { args: ProvidedFile[]; result: undefined }
  invalidate: { args: string[]; result: undefined }
}

export type Method = keyof Calls

export type Request = {
  [M in Method]: { id: number; method: M; args: Calls[M]["args"] }
}[Method]

export type Response =
  | { id: number; ok: true; value: unknown }
  /**
   * `crashed`: the engine trapped, and its worker cannot answer any more
   * calls. The client replaces it.
   */
  | { id: number; ok: false; error: string; crashed: boolean }

/** The part of `MessagePort` and `Worker` both sides use. */
export type Port = {
  postMessage(message: unknown): void
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void
  start?(): void
  close?(): void
  terminate?(): void
}
