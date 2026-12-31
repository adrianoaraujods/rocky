/**
 * `@rocky/engine`: the Typst engine (`rocky-engine`, WASM) behind a typed
 * async API (ADR-0015). Web apps get a Worker-backed engine from
 * `@rocky/engine/web`.
 */
export { createEngine, createPdfExporter } from "./client.ts"
export {
  createPackageReader,
  type PackageCache,
  type PackageReader,
  type PackageReaderOptions,
  TYPST_UNIVERSE,
} from "./packages.ts"
export type { Port } from "./protocol.ts"
export { darkTheme, type EngineTheme, lightTheme } from "./theme.ts"
export type {
  CompileResult,
  CompletionKind,
  CompletionOption,
  Completions,
  Diagnostic,
  Engine,
  EngineConfig,
  EngineOptions,
  FileContents,
  FileReader,
  FileRequest,
  Frame,
  Highlight,
  HoverDoc,
  NoteInput,
  NotePosition,
  NoteText,
  PdfError,
  PdfExporter,
  PdfResult,
  TextSpan,
} from "./types.ts"
