/**
 * The worker side of the engine: owns the WASM `TypstState` and answers
 * `createEngine`'s calls. Runs in the Web Worker (see `worker.ts`), or on a
 * `MessagePort` in tests.
 */
import type * as Wasm from "../wasm/rocky_engine.js"
import type { Calls, Port, ProvidedFile, Request } from "./protocol.ts"
import { isAtOrIn, noteFile, VAULT_ROOT } from "./paths.ts"
import { type EngineTheme, themeColorOrder } from "./theme.ts"
import type {
  CompileResult,
  EngineConfig,
  FileRequest,
  Highlight,
  TextSpan,
} from "./types.ts"

/** The parts of the generated WASM bindings the engine uses. */
export type EngineModule = Pick<
  typeof Wasm,
  "TypstState" | "ThemeColors" | "Rgb" | "takePanicGlobal"
>

/** What the worker loads before it can answer: the WASM module and fonts. */
export type EngineAssets = {
  module: EngineModule
  fonts: Uint8Array[]
  /** Reads the fonts Typst comes with, which only a PDF needs. */
  typstFonts?: () => Promise<Uint8Array[]>
}

/** The engine's own state: one `TypstState` plus the ids of open notes. */
class EngineHost {
  private readonly module: EngineModule
  private readonly state: Wasm.TypstState
  private readonly notes = new Map<string, { id: Wasm.FileId; width: number }>()
  /** The vault files the host provided. */
  private readonly provided = new Set<string>()
  /** Font families the host was already asked for, found or not. */
  private readonly askedFonts = new Set<string>()

  constructor(module: EngineModule, fonts: Uint8Array[]) {
    this.module = module
    this.state = new module.TypstState()
    this.installFonts(fonts)
  }

  compile({
    path,
    text,
    width,
    knownFrames,
  }: Calls["compile"]["args"]): Calls["compile"]["result"] {
    const note = this.note(path)
    if (note.width !== width) {
      this.state.resize(note.id, width, null)
      note.width = width
    }

    const known = new Set(knownFrames)
    const result = this.state.compilePaged(
      note.id,
      text,
      "",
      null,
      false,
      knownFrames,
    )

    const frames: CompileResult["frames"] = result.frames.map(
      ({ range, render }) => ({
        from: range.start,
        to: range.end,
        hash: render.hash,
        svg: known.has(render.hash) ? null : render.svg,
        width: render.width,
        height: render.height,
        xOffset: render.xOffset,
        yOffset: render.yOffset,
        textTop: render.textTop,
      }),
    )
    return {
      frames,
      defs: result.defs ?? null,
      diagnostics: result.diagnostics.map(
        ({ range, severity, message, hints }) => ({
          from: range.start,
          to: range.end,
          severity,
          message,
          hints,
        }),
      ),
      requests: [
        ...result.requests.map(toFileRequest),
        ...this.fontRequests(result.diagnostics),
      ],
      files: result.files,
    }
  }

  /** The note as plain Typst has it; the theme and width are not for it. */
  renderPdf({
    path,
    text,
  }: Calls["renderPdf"]["args"]): Calls["renderPdf"]["result"] {
    const { bytes, diagnostics, requests } = this.state.renderPdf(
      this.note(path).id,
      text,
    )
    return {
      pdf: bytes ?? null,
      errors: diagnostics
        .filter(({ severity }) => severity === "error")
        .map(({ message, file, line, range }) => {
          if (file !== undefined) return { message, file, line }
          // One that is nowhere in the note is said to be all of it.
          return range.start === 0 && range.end === text.length
            ? { message }
            : { message, line: text.slice(0, range.start).split("\n").length }
        }),
      requests: [
        ...requests.map(toFileRequest),
        ...this.fontRequests(diagnostics),
      ],
    }
  }

  installFonts(fonts: Uint8Array[]): void {
    for (const font of fonts) this.state.installFont(font)
  }

  highlight({ path, text }: Calls["highlight"]["args"]): Highlight[] {
    const { id } = this.note(path)
    const tokens: Highlight[] = this.state
      .highlight(id, text)
      .map(({ range, tag }) => ({ from: range.start, to: range.end, tag }))
    // The highlight pass parsed the text; these walks reuse its tree.
    for (const { from, to } of this.state.extractCodeSpans(id, text))
      tokens.push({ from, to, tag: "typ-code" })
    for (const { from, to } of this.state.extractEquations(id, text))
      tokens.push({ from, to, tag: "typ-equation" })
    return tokens
  }

  prose({ path, text }: Calls["prose"]["args"]): TextSpan[] {
    return this.state
      .extractProse(this.note(path).id, text)
      .map(({ from, to }) => ({ from, to }))
  }

  complete({
    path,
    text,
    pos,
    explicit,
  }: Calls["complete"]["args"]): Calls["complete"]["result"] {
    const id = this.sync(path, text)
    const result = this.state.autocomplete(id, pos, explicit)
    if (!result || result.completions.length === 0) return null
    return {
      from: result.offset,
      options: result.completions.map(({ type, label, apply, detail }) => ({
        label,
        kind: type,
        ...(apply ? { apply } : {}),
        ...(detail ? { detail } : {}),
      })),
    }
  }

  hover({
    path,
    text,
    pos,
    side,
  }: Calls["hover"]["args"]): Calls["hover"]["result"] {
    const id = this.sync(path, text)
    const tooltip = this.state.hover(id, pos, side)
    if (!tooltip) return null
    // A value comes back as highlighted HTML; everything else is prose.
    return tooltip.startsWith("<code>")
      ? { kind: "code", html: tooltip }
      : { kind: "text", text: tooltip }
  }

  configure({ theme, lineHeightRatio }: Partial<EngineConfig>): void {
    if (theme) this.state.setTheme(this.themeColors(theme))
    if (lineHeightRatio !== undefined)
      this.state.setLineHeightRatio(lineHeightRatio)
  }

  /**
   * Forgets the cached source or file at each vault-root path, or in the
   * folder there (`/` for the whole vault), so the next compile asks the host
   * for it again. `provide` inserted both kinds with
   * `createFileId`, so removal keys on the same id; `removeFile` drops
   * sources and binary files alike and bumps the source revisions.
   *
   * A note has the same id as its file, so this drops the engine's state for
   * it too. Its entry goes with it, and the note's next call starts afresh.
   */
  invalidate(paths: string[]): void {
    const changed = new Set(paths)
    const forgotten = new Set(paths)
    forgotten.delete(VAULT_ROOT)
    for (const path of this.provided)
      if (isAtOrIn(path, changed)) {
        forgotten.add(path)
        this.provided.delete(path)
      }
    for (const note of this.notes.keys()) {
      const file = noteFile(note)
      if (!isAtOrIn(file, changed)) continue
      forgotten.add(file)
      this.notes.delete(note)
    }
    for (const path of forgotten)
      this.state.removeFile(this.state.createFileId(path))
  }

  /**
   * Typst warns about font families it has no font for; each becomes a
   * request, so a shell can install the family from the system.
   */
  private fontRequests(diagnostics: Wasm.TypstDiagnostic[]): FileRequest[] {
    const families = new Set<string>()
    for (const { severity, message } of diagnostics) {
      const family = UNKNOWN_FONT.exec(message)?.[1]
      if (severity === "warning" && family && !this.askedFonts.has(family))
        families.add(family)
    }
    return [...families].map((family) => ({ kind: "font", family }))
  }

  provide(files: ProvidedFile[]): void {
    for (const { request, bytes } of files) {
      if (request.kind === "font") {
        this.askedFonts.add(request.family)
        for (const font of [bytes ?? []].flat()) this.state.installFont(font)
        continue
      }
      if (!bytes) continue
      if (Array.isArray(bytes))
        throw new Error("Only font requests take several files")
      if (request.kind !== "package") this.provided.add(request.path)
      switch (request.kind) {
        case "source":
          this.state.insertSource(
            this.state.createFileId(request.path),
            new TextDecoder().decode(bytes),
          )
          break
        case "file":
          this.state.insertFile(this.state.createFileId(request.path), bytes)
          break
        case "package":
          this.state.installPackage(request.spec, bytes)
          break
      }
    }
  }

  /** The engine's id for a note, created on first use. */
  private note(path: string): { id: Wasm.FileId; width: number } {
    let note = this.notes.get(path)
    if (!note) {
      note = { id: this.state.createSourceId(path), width: Number.NaN }
      this.notes.set(path, note)
    }
    return note
  }

  /**
   * Brings the engine's copy of a note up to `text` without rendering, so
   * completion and hover answer for what the user typed, not the last
   * compile.
   */
  private sync(path: string, text: string): Wasm.FileId {
    const { id } = this.note(path)
    this.state.syncSource(id, text, "")
    return id
  }

  private themeColors(theme: EngineTheme): Wasm.ThemeColors {
    const colors = themeColorOrder.map((name) => {
      const hex = /^#([0-9a-f]{6})$/i.exec(theme[name])?.[1]
      if (!hex)
        throw new Error(`theme.${name} must be #rrggbb, got "${theme[name]}"`)
      const value = Number.parseInt(hex, 16)
      return new this.module.Rgb(
        (value >> 16) & 255,
        (value >> 8) & 255,
        value & 255,
      )
    })
    return new this.module.ThemeColors(
      ...(colors as ConstructorParameters<typeof Wasm.ThemeColors>),
    )
  }
}

const UNKNOWN_FONT = /^unknown font family: (.+)$/

function toFileRequest(request: Wasm.TypstRequest): FileRequest {
  switch (request.type) {
    case "source":
      return { kind: "source", path: request.value }
    case "file":
      return { kind: "file", path: request.value }
    case "package": {
      const { namespace, name, version } = request.value
      return { kind: "package", spec: `@${namespace}/${name}:${version}` }
    }
  }
}

/**
 * Whether an error is a WASM trap (a Rust panic, or a stack overflow, which
 * is a `RangeError` or Firefox's `InternalError`) rather than an error the
 * engine returned. A trap does not unwind: `TypstState` stays borrowed, and
 * every later call fails with "recursive use of an object".
 */
function isTrap(error: unknown): boolean {
  return (
    error instanceof Error &&
    ["RuntimeError", "RangeError", "InternalError"].includes(error.name)
  )
}

/**
 * Answers engine calls arriving on `port`. `load` runs once, on the first
 * call; calls are handled one at a time, in order.
 */
export function serveEngine(
  port: Port,
  load: () => Promise<EngineAssets>,
): void {
  let assets: Promise<EngineAssets> | undefined
  let host: Promise<EngineHost> | undefined
  let takePanic: EngineModule["takePanicGlobal"] | undefined
  let typstFonts: Promise<void> | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const handle = async (request: Request): Promise<unknown> => {
    assets ??= load()
    host ??= assets.then(({ module, fonts }) => {
      takePanic = module.takePanicGlobal
      return new EngineHost(module, fonts)
    })
    const engine = await host
    switch (request.method) {
      case "compile":
        return engine.compile(request.args)
      case "renderPdf":
        typstFonts ??= assets
          .then((loaded) => loaded.typstFonts?.() ?? [])
          .then((fonts) => engine.installFonts(fonts))
        await typstFonts
        return engine.renderPdf(request.args)
      case "highlight":
        return engine.highlight(request.args)
      case "prose":
        return engine.prose(request.args)
      case "complete":
        return engine.complete(request.args)
      case "hover":
        return engine.hover(request.args)
      case "configure":
        return engine.configure(request.args)
      case "provide":
        return engine.provide(request.args)
      case "invalidate":
        return engine.invalidate(request.args)
    }
  }

  port.addEventListener("message", (event: MessageEvent<Request>) => {
    const request = event.data
    queue = queue.then(async () => {
      try {
        port.postMessage({
          id: request.id,
          ok: true,
          value: await handle(request),
        })
      } catch (error) {
        const crashed = isTrap(error)
        const message = error instanceof Error ? error.message : String(error)
        port.postMessage({
          id: request.id,
          ok: false,
          error: crashed
            ? `the engine crashed (${takePanic?.() ?? message})`
            : message,
          crashed,
        })
      }
    })
  })
  port.start?.()
}
