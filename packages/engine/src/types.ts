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

/** A note's current text, for the language-help calls. */
export type NoteText = {
  /** Vault-relative path of the note. */
  path: string
  /** The note's full source text, as the editor has it now. */
  text: string
}

/**
 * A highlighted piece of a note's source. `tag` is a space-separated list of
 * CSS classes, such as `typ-func` or `typ-heading typ-heading-level-2`. Whole
 * code expressions (`typ-code`) and equations (`typ-equation`) are tagged as
 * well, around the tokens inside them.
 */
export type Highlight = {
  /** UTF-16 range in the note's text. */
  from: number
  to: number
  tag: string
}

/** A piece of a note's source, in UTF-16 offsets. */
export type TextSpan = { from: number; to: number }

/** A position in a note, for completion and hover. */
export type NotePosition = NoteText & {
  /** UTF-16 offset of the cursor. */
  pos: number
}

export type CompletionKind =
  | "syntax"
  | "func"
  | "type"
  | "param"
  | "constant"
  | "path"
  | "package"
  | "label"
  | "font"
  | "symbol"

export type CompletionOption = {
  label: string
  kind: CompletionKind
  /**
   * Text to insert instead of the label. It can hold snippet fields such as
   * `${}` or `${size}` where the user types next.
   */
  apply?: string
  /** One-line documentation. */
  detail?: string
}

export type Completions = {
  /** Where the completed word starts: the options replace `from`..`pos`. */
  from: number
  options: CompletionOption[]
}

/** Documentation for the code under a position. */
export type HoverDoc =
  /** Prose, with inline code between backticks. */
  | { kind: "text"; text: string }
  /** A value, as syntax-highlighted HTML (`<code>` with tagged spans). */
  | { kind: "code"; html: string }

/** Why a note could not be made a PDF. */
export type PdfError = {
  message: string
  /** The imported file it is in; none for the note itself. */
  file?: string
  /** Its line there, from 1, when it is about one. */
  line?: number
}

export type PdfResult = { pdf: Uint8Array } | { errors: PdfError[] }

/**
 * Makes a note a PDF, as plain Typst does: with its own page settings and
 * Typst's own fonts, and nothing of the preview's look. A note with errors gives
 * those instead.
 */
export type PdfExporter = (note: NoteText) => Promise<PdfResult>

/** The Typst engine, running in a Web Worker. Every call is asynchronous. */
export type Engine = {
  /** Compiles a note into frames, fetching other files it needs first. */
  compile(note: NoteInput): Promise<CompileResult>
  /** Tags a note's syntax for highlighting. */
  highlight(note: NoteText): Promise<Highlight[]>
  /**
   * The parts of a note that are read as text: no code, maths, links' targets,
   * labels or comments.
   */
  prose(note: NoteText): Promise<TextSpan[]>
  /**
   * Completions at a position: functions, their parameters, variables and
   * more. `explicit` is true when the user asked for them (Ctrl+Space);
   * otherwise fewer places offer completions. `null` when there are none.
   */
  complete(
    at: NotePosition & { explicit: boolean },
  ): Promise<Completions | null>
  /**
   * Documentation for what is at a position. `side` says which character the
   * pointer is over: `-1` the one before `pos`, `1` the one after.
   */
  hover(at: NotePosition & { side: -1 | 1 }): Promise<HoverDoc | null>
  /** Changes the theme or line height. Later compiles use it. */
  configure(config: Partial<EngineConfig>): Promise<void>
  /**
   * Forgets the vault files at these vault-root paths (the paths of
   * `FileRequest`, such as `/folder/x.typ`), so the next compile asks the
   * host for them again. Call it when a file a note imports or reads has
   * changed (issue #68), appeared or gone. A folder stands for everything in
   * it, and `/` for the whole vault, when another one is opened.
   *
   * Resolves to the notes whose last compile read any of them, or looked for
   * it, since they were last forgotten: also a file no path in the note's text
   * names.
   */
  invalidate(paths: string[]): Promise<string[]>
  /** Stops the worker. Pending calls reject. */
  dispose(): void
}
