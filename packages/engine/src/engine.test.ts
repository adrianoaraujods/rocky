/**
 * The engine's public API, driven exactly as the app drives it: `createEngine`
 * over a message port. The other end of the port runs `serveEngine`, the code
 * the Web Worker runs, with the real WASM engine and bundled fonts. Only the
 * transport differs: a MessageChannel instead of a Worker.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import * as wasm from "../wasm/rocky_engine.js"
import {
  createEngine,
  darkTheme,
  type Engine,
  type EngineOptions,
  type FileRequest,
  lightTheme,
} from "./index.ts"
import { serveEngine } from "./serve.ts"

const pkg = resolve(import.meta.dirname, "..")

wasm.initSync({ module: readFileSync(join(pkg, "wasm/rocky_engine_bg.wasm")) })

const fonts = ["text", "code", "math"].flatMap((family) =>
  readdirSync(join(pkg, "fonts", family))
    .filter((file) => /\.(ttf|otf)$/.test(file))
    .map((file) => readFileSync(join(pkg, "fonts", family, file))),
)

const engines: Engine[] = []

function engine(options?: EngineOptions): Engine {
  const { port1, port2 } = new MessageChannel()
  serveEngine(port2, async () => ({ module: wasm, fonts }))
  const created = createEngine(port1, options)
  engines.push(created)
  return created
}

afterEach(() => {
  for (const created of engines.splice(0)) created.dispose()
})

const note = [
  "= Welcome",
  "",
  "A paragraph of text.",
  "",
  "$ sum_(k=1)^n k = (n(n+1)) / 2 $",
  "",
].join("\n")

describe("compile", () => {
  it("turns a note into frames, one per top-level block, with SVG", async () => {
    const result = await engine().compile({
      path: "welcome.typ",
      text: note,
      width: 600,
    })

    expect(result.frames).toHaveLength(3)
    expect(result.frames.map(({ from, to }) => note.slice(from, to))).toEqual([
      "= Welcome",
      "A paragraph of text.",
      "$ sum_(k=1)^n k = (n(n+1)) / 2 $",
    ])
    for (const frame of result.frames) {
      expect(frame.svg).toMatch(/^<svg/)
      expect(frame.height).toBeGreaterThan(0)
    }
    expect(result.diagnostics).toEqual([])
  })
})

describe("frame hashes", () => {
  it("sends no SVG for frames the caller already has", async () => {
    const rocky = engine()
    const first = await rocky.compile({
      path: "edit.typ",
      text: note,
      width: 600,
    })

    const edited = note.replace("A paragraph of text.", "An edited paragraph.")
    const second = await rocky.compile({
      path: "edit.typ",
      text: edited,
      width: 600,
      knownFrames: first.frames.map((frame) => frame.hash),
    })

    const [heading, paragraph, equation] = second.frames
    expect(heading?.hash).toBe(first.frames[0]?.hash)
    expect(heading?.svg).toBeNull()
    expect(equation?.hash).toBe(first.frames[2]?.hash)
    expect(equation?.svg).toBeNull()
    expect(paragraph?.hash).not.toBe(first.frames[1]?.hash)
    expect(paragraph?.svg).toMatch(/^<svg/)
  })
})

describe("configure", () => {
  const paragraph = { path: "theme.typ", text: "Some text.\n", width: 600 }

  it("typesets frames in the configured theme's colours", async () => {
    const rocky = engine()

    const light = await rocky.compile(paragraph)
    expect(light.frames[0]?.svg).toContain(lightTheme.text)

    await rocky.configure({ theme: darkTheme })
    const dark = await rocky.compile(paragraph)
    expect(dark.frames[0]?.svg).toContain(darkTheme.text)
    expect(dark.frames[0]?.svg).not.toContain(lightTheme.text)
    expect(dark.frames[0]?.hash).not.toBe(light.frames[0]?.hash)
  })

  it("aligns frames to the configured editor line height", async () => {
    const rocky = engine()

    await rocky.configure({ lineHeightRatio: 1.4 })
    const tight = await rocky.compile(paragraph)
    await rocky.configure({ lineHeightRatio: 2 })
    const loose = await rocky.compile(paragraph)

    const [tightFrame] = tight.frames
    const [looseFrame] = loose.frames
    // The frame grows by the extra leading (0.6em of 16px), half above.
    expect(tightFrame!.yOffset - looseFrame!.yOffset).toBeCloseTo(4.8, 1)
    expect(looseFrame!.height - tightFrame!.height).toBeCloseTo(9.6, 1)
  })

  it("rejects a colour that is not #rrggbb", async () => {
    await expect(
      engine().configure({ theme: { ...lightTheme, text: "red" } }),
    ).rejects.toThrow('theme.text must be #rrggbb, got "red"')
  })
})

describe("file requests", () => {
  const importing = {
    path: "notes/uses-lib.typ",
    text: '#import "/templates/lib.typ": greet\n\n#greet("Rocky")\n',
    width: 600,
  }

  it("asks the host for files a note imports, then renders with them", async () => {
    const requests: FileRequest[] = []
    const rocky = engine({
      readFile: async (request) => {
        requests.push(request)
        return new TextEncoder().encode("#let greet(name) = [Hello, #name!]\n")
      },
    })

    const result = await rocky.compile(importing)

    expect(requests).toEqual([{ kind: "source", path: "/templates/lib.typ" }])
    expect(result.diagnostics).toEqual([])
    // The import renders nothing, so the call is the only frame.
    expect(result.frames).toHaveLength(1)
    const [greeting] = result.frames
    expect(importing.text.slice(greeting!.from, greeting!.to)).toBe(
      '#greet("Rocky")',
    )
    expect(greeting!.svg).toMatch(/^<svg/)
  })

  it("reports a file the host does not have as a diagnostic", async () => {
    const requests: FileRequest[] = []
    const rocky = engine({
      readFile: async (request) => {
        requests.push(request)
        return null
      },
    })

    const result = await rocky.compile(importing)

    // The host is asked once per compile, not again for every retry.
    expect(requests).toEqual([{ kind: "source", path: "/templates/lib.typ" }])

    expect(result.diagnostics.map((d) => d.severity)).toContain("error")
    expect(
      result.diagnostics.some((d) => d.message.includes("templates/lib.typ")),
    ).toBe(true)
  })
})
