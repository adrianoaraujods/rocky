/**
 * The worker side of the engine: owns the WASM `TypstState` and answers
 * `createEngine`'s calls. Runs in the Web Worker (see `worker.ts`), or on a
 * `MessagePort` in tests.
 */
import type * as Wasm from "../wasm/rocky_engine.js"
import type { Calls, Port, ProvidedFile, Request } from "./protocol.ts"
import { type EngineTheme, themeColorOrder } from "./theme.ts"
import type { CompileResult, EngineConfig, FileRequest } from "./types.ts"

/** The parts of the generated WASM bindings the engine uses. */
export type EngineModule = Pick<
  typeof Wasm,
  "TypstState" | "ThemeColors" | "Rgb"
>

/** What the worker loads before it can answer: the WASM module and fonts. */
export type EngineAssets = {
  module: EngineModule
  fonts: Uint8Array[]
}

/** The engine's own state: one `TypstState` plus the ids of open notes. */
class EngineHost {
  private readonly module: EngineModule
  private readonly state: Wasm.TypstState
  private readonly notes = new Map<string, { id: Wasm.FileId; width: number }>()
  /** Font families the host was already asked for, found or not. */
  private readonly askedFonts = new Set<string>()

  constructor(module: EngineModule, fonts: Uint8Array[]) {
    this.module = module
    this.state = new module.TypstState()
    for (const font of fonts) this.state.installFont(font)
  }

  compile({
    path,
    text,
    width,
    knownFrames,
  }: Calls["compile"]["args"]): Calls["compile"]["result"] {
    let note = this.notes.get(path)
    if (!note) {
      note = { id: this.state.createSourceId(path), width: Number.NaN }
      this.notes.set(path, note)
    }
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
    }
  }

  configure({ theme, lineHeightRatio }: Partial<EngineConfig>): void {
    if (theme) this.state.setTheme(this.themeColors(theme))
    if (lineHeightRatio !== undefined)
      this.state.setLineHeightRatio(lineHeightRatio)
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
 * Answers engine calls arriving on `port`. `load` runs once, on the first
 * call; calls are handled one at a time, in order.
 */
export function serveEngine(
  port: Port,
  load: () => Promise<EngineAssets>,
): void {
  let host: Promise<EngineHost> | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const handle = async (request: Request): Promise<unknown> => {
    host ??= load().then(({ module, fonts }) => new EngineHost(module, fonts))
    const engine = await host
    switch (request.method) {
      case "compile":
        return engine.compile(request.args)
      case "configure":
        return engine.configure(request.args)
      case "provide":
        return engine.provide(request.args)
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
        port.postMessage({
          id: request.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    })
  })
  port.start?.()
}
