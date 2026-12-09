import type { EngineTheme } from "./theme.ts"

/** A note to compile. */
export type NoteInput = {
  /** Vault-relative path of the note, such as `Projects/Ideas.typ`. */
  path: string
  /** The note's full source text. */
  text: string
  /** Page width in CSS pixels (one Typst point per pixel). */
  width: number
  /**
   * Hashes of frames whose SVG the caller already holds. Those frames come
   * back with `svg: null`, so unchanged frames cost nothing to send.
   */
  knownFrames?: Iterable<number>
}

/** One top-level block of a note, rendered. */
export type Frame = {
  /** Start of the block's source, as a UTF-16 offset into the text. */
  from: number
  /** End of the block's source, as a UTF-16 offset into the text. */
  to: number
  /** Content hash of the rendered frame. Equal hashes render the same SVG. */
  hash: number
  /** The frame's SVG markup, or `null` when its hash was in `knownFrames`. */
  svg: string | null
  /** Frame size in CSS pixels. */
  width: number
  height: number
  /** Offset of the frame's crop inside the page, in CSS pixels. */
  xOffset: number
  yOffset: number
  /** Distance from the frame's top to its first line box, in CSS pixels. */
  textTop: number
}

export type Diagnostic = {
  /** UTF-16 range in the note's text. */
  from: number
  to: number
  severity: "error" | "warning" | "info" | "hint"
  message: string
  hints: string[]
}

export type CompileResult = {
  frames: Frame[]
  /**
   * Glyph and gradient definitions the frames' SVG references by id. Place
   * them once in the document (inside an `<svg><defs>`); ids are content
   * hashes, so newer definitions never break older frames.
   */
  defs: string | null
  diagnostics: Diagnostic[]
}

/** Something a compile needed that the engine does not have yet. */
export type FileRequest =
  /** A Typst source, such as an `#import`ed or `#include`d note. */
  | { kind: "source"; path: string }
  /** A binary file, such as an `#image`. */
  | { kind: "file"; path: string }
  /** A Typst Universe package: answer with its `.tar.gz` bytes. */
  | { kind: "package"; spec: string }
  /**
   * A font family a note names that the engine does not have, lowercased as
   * Typst reports it: answer with every font file of the family (desktop
   * shells read them from the system). Asked once per engine.
   */
  | { kind: "font"; family: string }

/**
 * Answers a file request with the file's bytes (UTF-8 text for sources), or
 * `null` when it does not exist. Font requests may be answered with several
 * files. The app answers through the core client.
 */
export type FileReader = (request: FileRequest) => Promise<FileContents>

/** What a `FileReader` answers: bytes, several font files, or `null`. */
export type FileContents = Uint8Array | Uint8Array[] | null

export type EngineConfig = {
  /** Colours frames are typeset in. Defaults to `lightTheme`. */
  theme: EngineTheme
  /**
   * The editor's line height as a multiple of the text size. Frames align
   * their first baseline with the editor's source text using it.
   */
  lineHeightRatio: number
}

export type EngineOptions = {
  /** Answers the engine's requests for other files. Without it they fail. */
  readFile?: FileReader
}

/** The Typst engine, running in a Web Worker. Every call is asynchronous. */
export type Engine = {
  /** Compiles a note into frames, fetching other files it needs first. */
  compile(note: NoteInput): Promise<CompileResult>
  /** Changes the theme or line height. Later compiles use it. */
  configure(config: Partial<EngineConfig>): Promise<void>
  /** Stops the worker. Pending calls reject. */
  dispose(): void
}
