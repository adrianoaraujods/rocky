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
  type CompileResult,
  createEngine,
  darkTheme,
  type Engine,
  type EngineOptions,
  type FileRequest,
  type Frame,
  lightTheme,
} from "./index.ts"
import { serveEngine } from "./serve.ts"

const pkg = resolve(import.meta.dirname, "..")

wasm.initSync({ module: readFileSync(join(pkg, "wasm/rocky_engine_bg.wasm")) })

/** The bundled font files in `fonts/<dirs>`. */
function fontFiles(...dirs: string[]): Uint8Array[] {
  return dirs.flatMap((dir) =>
    readdirSync(join(pkg, "fonts", dir))
      .filter((file) => /\.(ttf|otf)$/.test(file))
      .map((file) => readFileSync(join(pkg, "fonts", dir, file))),
  )
}

const fonts = fontFiles("text", "code", "math")

const engines: Engine[] = []

/** An engine; `installed` replaces the fonts it starts with. */
function engine(options?: EngineOptions, installed = fonts): Engine {
  const { port1, port2 } = new MessageChannel()
  serveEngine(port2, async () => ({ module: wasm, fonts: installed }))
  const created = createEngine(() => port1, options)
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

/** The nth frame whose source is exactly `source`. */
function frameOf(
  text: string,
  result: CompileResult,
  source: string,
  nth = 0,
): Frame {
  const found = result.frames.filter(
    (frame) => text.slice(frame.from, frame.to) === source,
  )[nth]
  if (!found) throw new Error(`No frame renders "${source}"`)
  return found
}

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

/** The SVG of the frame that renders exactly `source`. */
const compileLink = async (text: string, source: string) => {
  const result = await engine().compile({ path: "l.typ", text, width: 600 })
  expect(result.diagnostics).toEqual([])
  return frameOf(text, result, source).svg ?? ""
}

/** How many paths a frame draws: its own outline is a path without a width. */
function drawnLines(svg: string): number {
  return [...svg.matchAll(/<path(?![^>]* stroke-width="0")/g)].length
}

describe("links", () => {
  it.each(["Work/Ideas#intro", "https://typst.app"])(
    "draws a link to %s as text in the accent colour, and keeps its target",
    async (target) => {
      const svg = await compileLink(
        `#link("${target}")[Ideas]\n`,
        `#link("${target}")[Ideas]`,
      )
      expect(svg).toContain(`href="${target}"`)
      const fills = [...svg.matchAll(/<use[^>]* fill="([^"]+)"/g)]
      expect(new Set(fills.map(([, fill]) => fill))).toEqual(
        new Set([lightTheme.accent]),
      )
      expect(drawnLines(svg)).toBe(0)
    },
  )

  it("lets a show rule in the note change the look", async () => {
    const link = '#link("Ideas")[Ideas]'
    const svg = await compileLink(
      `#show link: set text(fill: rgb("#123456"))\n#show link: underline\n\n${link}\n`,
      link,
    )
    expect(svg).toContain('fill="#123456"')
    expect(svg).not.toContain(lightTheme.accent)
    expect(drawnLines(svg)).toBe(1)
  })

  it("marks the text of a link in the source", async () => {
    const text = '#link("Ideas")[to ideas] and #link("Plan")\n'
    const tokens = await engine().highlight({ path: "l.typ", text })
    expect(
      tokens
        .filter(({ tag }) => tag === "typ-link")
        .map(({ from, to }) => text.slice(from, to)),
    ).toEqual(["to ideas", "Plan"])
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

describe("typing", () => {
  it("keeps the hashes of the other frames while a block's text grows", async () => {
    const rocky = engine()
    const before = await rocky.compile({
      path: "t.typ",
      text: note,
      width: 600,
    })

    let text = note
    for (const typed of ["A", " p", "ar", "agraph of more text."]) {
      text = text.replace(
        "A paragraph of text.",
        `A paragraph of text.${typed}`,
      )
      const after = await rocky.compile({ path: "t.typ", text, width: 600 })
      expect(after.frames[0]?.hash).toBe(before.frames[0]?.hash)
      expect(after.frames[2]?.hash).toBe(before.frames[2]?.hash)
    }
  })

  it("keeps the hashes of frames below a block that grows taller", async () => {
    const below = [
      "== A heading",
      "Some more text.",
      "- A list item",
      "- Another item",
      "$ sum_(k=1)^n k = (n(n+1)) / 2 $",
      "#table(columns: 2, [a], [b])",
    ]
    const text = ["= Title", "A paragraph of text.", ...below].join("\n\n")
    const rocky = engine()
    const before = await rocky.compile({ path: "t.typ", text, width: 300 })

    for (const grown of [
      // Wraps onto a second line.
      text.replace("of text.", "of text that is long enough to wrap."),
      text.replace("of text.", "of text. \\\nWith a line break."),
    ]) {
      const after = await rocky.compile({
        path: "t.typ",
        text: grown,
        width: 300,
      })
      for (const block of below)
        expect(frameOf(grown, after, block).hash).toBe(
          frameOf(text, before, block).hash,
        )
    }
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

/** A note that computes the paths of the files it reads. */
const reading = (path: string, ...names: string[]) => ({
  path,
  text: names.map((name) => `#csv("/data/" + "${name}").len()`).join("\n"),
  width: 600,
})

describe("invalidate", () => {
  const importing = {
    path: "notes/uses-lib.typ",
    text: '#import "/templates/lib.typ": greet\n\n#greet("Rocky")\n',
    width: 600,
  }

  it("makes the next compile ask for a file again", async () => {
    const asked: string[] = []
    const rocky = engine({
      readFile: async (request) => {
        if (request.kind === "source") asked.push(request.path)
        return new TextEncoder().encode("#let greet(name) = [Hello, #name!]\n")
      },
    })

    await rocky.compile(importing)
    expect(asked).toEqual(["/templates/lib.typ"])

    await rocky.invalidate(["/templates/lib.typ"])

    await rocky.compile(importing)
    // The engine dropped its cached copy, so it asked for the file again
    // instead of rendering from the one it already held.
    expect(asked).toEqual(["/templates/lib.typ", "/templates/lib.typ"])
  })

  it("makes the next compile report a file that is now gone", async () => {
    let present = true
    const rocky = engine({
      readFile: async (request) =>
        request.kind === "source" && present
          ? new TextEncoder().encode("#let greet(name) = [Hello, #name!]\n")
          : null,
    })

    await rocky.compile(importing)
    await rocky.invalidate(["/templates/lib.typ"])
    present = false

    const result = await rocky.compile(importing)
    // With the cached copy gone and the host answering null, the compile
    // fails on the missing import rather than rendering stale content.
    expect(result.diagnostics.map((d) => d.severity)).toContain("error")
  })

  it("answers with the notes that asked for a file", async () => {
    const files: Record<string, string> = {
      "/data/a.csv": "a,b\n",
      "/data/deep/b.csv": "c,d\n",
    }
    const rocky = engine({
      readFile: async (request) =>
        request.kind === "file" && files[request.path]
          ? new TextEncoder().encode(files[request.path])
          : null,
    })
    await rocky.compile(reading("one.typ", "a.csv", "missing.csv"))
    await rocky.compile(reading("two.typ", "deep/b.csv"))

    expect(await rocky.invalidate(["/data/deep"])).toEqual(["two.typ"])
    expect(await rocky.invalidate(["/data/missing.csv"])).toEqual(["one.typ"])
    expect(await rocky.invalidate(["/dat", "/data/other.csv"])).toEqual([])

    await rocky.compile(reading("two.typ"))
    expect(await rocky.invalidate(["/data"])).toEqual(["one.typ"])
    expect(await rocky.invalidate(["/data"])).toEqual([])
  })

  it("answers with every note that read a file, whoever had the engine load it", async () => {
    const rocky = engine({
      readFile: async () => new TextEncoder().encode("a,b\n"),
    })
    await rocky.compile(reading("one.typ", "a.csv"))
    await rocky.compile(reading("two.typ", "a.csv"))
    // Nothing is left to typeset the second time.
    await rocky.compile(reading("two.typ", "a.csv"))
    expect(await rocky.invalidate(["/data/a.csv"])).toEqual([
      "one.typ",
      "two.typ",
    ])
  })

  it("answers with a note that read another open one", async () => {
    const rocky = engine()
    await rocky.compile({ path: "part.typ", text: "First", width: 600 })
    await rocky.compile({
      path: "whole.typ",
      text: '#include "pa" + "rt.typ"\n',
      width: 600,
    })
    expect(await rocky.invalidate(["/part.typ"])).toEqual(["whole.typ"])
  })

  it("answers with a note that was reading a file as it changed", async () => {
    const rocky = engine({
      readFile: async () => new TextEncoder().encode("a,b\n"),
    })
    await rocky.compile(reading("one.typ", "a.csv"))
    const compiling = rocky.compile(reading("two.typ", "a.csv"))
    expect(await rocky.invalidate(["/data/a.csv"])).toEqual([
      "one.typ",
      "two.typ",
    ])
    await compiling
  })

  it("forgets every file and note of the vault", async () => {
    let saved = "First"
    const rocky = engine({
      readFile: async () => new TextEncoder().encode(saved),
    })
    // One the engine asked for, and one that was open.
    await rocky.compile({ path: "open.typ", text: saved, width: 600 })
    const drawn = () =>
      Promise.all(
        ["in/a.typ", "open.typ"].map(async (path) => {
          const { frames, diagnostics } = await rocky.compile({
            path: `uses/${path}`,
            text: `#include "/${path}"\n`,
            width: 600,
          })
          expect(diagnostics).toEqual([])
          return frames[0]?.hash
        }),
      )
    const [asked, open] = await drawn()

    saved = "Second, longer"
    await rocky.invalidate(["/"])
    const [askedNow, openNow] = await drawn()
    expect(askedNow).toBeDefined()
    expect(askedNow).not.toBe(asked)
    expect(openNow).toBeDefined()
    expect(openNow).not.toBe(open)
  })

  it("does not bring back a note that waited for a file as the vault was forgotten", async () => {
    let forget: (() => Promise<unknown>) | undefined
    const rocky = engine({
      readFile: async (request) => {
        const change = forget
        forget = undefined
        await change?.()
        return "path" in request && request.path === "/old.typ"
          ? new TextEncoder().encode("The other vault's")
          : new TextEncoder().encode("a,b\n")
      },
    })
    forget = () => rocky.invalidate(["/"])
    const old = await rocky.compile(reading("old.typ", "a.csv"))
    // Whoever asked for it still gets it whole.
    expect(old.diagnostics).toEqual([])

    const embeds = { path: "b.typ", text: '#include "old.typ"\n', width: 600 }
    const included = await rocky.compile(embeds)
    const expected = await engine({
      readFile: async () => new TextEncoder().encode("The other vault's"),
    }).compile(embeds)
    expect(included.frames).toEqual(expected.frames)
  })

  it("forgets a note that was open in a folder", async () => {
    const rocky = engine({ readFile: async () => null })
    const embeds = { path: "b.typ", text: '#include "in/a.typ"\n', width: 600 }
    await rocky.compile({ path: "in/a.typ", text: "First", width: 600 })
    expect((await rocky.compile(embeds)).diagnostics).toEqual([])

    await rocky.invalidate(["/in"])
    const { diagnostics } = await rocky.compile(embeds)
    expect(diagnostics.map((d) => d.severity)).toContain("error")
  })

  it("forgets the files in a folder", async () => {
    const asked: string[] = []
    const rocky = engine({
      readFile: async (request) => {
        if (request.kind === "source") asked.push(request.path)
        return new TextEncoder().encode("#let greet(name) = [Hello, #name!]\n")
      },
    })
    await rocky.compile(importing)
    await rocky.invalidate(["/templates"])
    await rocky.compile(importing)
    expect(asked).toEqual(["/templates/lib.typ", "/templates/lib.typ"])
  })

  it("reads a file again that changed while the host read it, and it alone", async () => {
    let saved = "First"
    const asked: string[] = []
    let whileReading: (() => Promise<unknown>) | undefined
    const rocky = engine({
      readFile: async (request) => {
        if (request.kind === "source") asked.push(request.path)
        const read = new TextEncoder().encode(saved)
        const change = whileReading
        whileReading = undefined
        await change?.()
        return read
      },
    })
    const embeds = { path: "b.typ", text: '#include "a.typ"\n', width: 600 }
    const first = await rocky.compile(embeds)
    await rocky.invalidate(["/a.typ"])

    whileReading = () => {
      saved = "Second, longer"
      return rocky.invalidate(["/a.typ"])
    }
    const second = await rocky.compile(embeds)
    expect(second.diagnostics).toEqual([])
    expect(second.frames).not.toEqual(first.frames)
    expect(asked).toEqual(["/a.typ", "/a.typ", "/a.typ"])
    // The engine has it now and will not ask, but the note did.
    expect(await rocky.invalidate(["/a.typ"])).toEqual(["b.typ"])

    whileReading = () => rocky.invalidate(["/other.typ"])
    await rocky.compile(embeds)
    expect(asked).toHaveLength(4)
  })

  // Every save invalidates the saved note, which is usually still open.
  it.each(["Folder/Open.typ", "/Folder/Open.typ", "Folder/Open.md"])(
    "keeps answering for the open note %s",
    async (path) => {
      const rocky = engine()
      const input = { path, text: "== asd\nasd\n\n\n", width: 600 }
      const at = { path, text: "#tex", pos: 4 }
      const before = await rocky.compile(input)
      const tokens = await rocky.highlight(input)
      expect(tokens).not.toEqual([])

      await rocky.invalidate(["/Folder/Open.typ"])
      expect(await rocky.highlight(input)).toEqual(tokens)
      expect(await rocky.compile(input)).toEqual(before)

      await rocky.invalidate(["/Folder/Open.typ"])
      expect(await rocky.complete({ ...at, explicit: true })).not.toBeNull()
      await rocky.invalidate(["/Folder/Open.typ"])
      expect(await rocky.hover({ ...at, pos: 2, side: 1 })).toBeNull()
    },
  )

  it("reads a note that was open from the host again", async () => {
    let saved = "First"
    const rocky = engine({
      readFile: async () => new TextEncoder().encode(saved),
    })
    const embeds = { path: "b.typ", text: '#include "a.typ"\n', width: 600 }
    await rocky.compile({ path: "a.typ", text: saved, width: 600 })
    const first = await rocky.compile(embeds)

    saved = "Second, longer"
    await rocky.invalidate(["/a.typ"])
    const second = await rocky.compile(embeds)
    expect(second.diagnostics).toEqual([])
    expect(second.frames).not.toEqual(first.frames)
  })
})

describe("font requests", () => {
  // The engine starts without the code font, as a desktop shell's engine
  // starts without the system's fonts.
  const withoutCodeFont = fontFiles("text", "math")
  const usesCodeFont = {
    path: "fonts.typ",
    text: '#set text(font: "Iosevka Concrete Code")\n\nSome text.\n',
    width: 600,
  }

  it("asks the host for a font family a note names, then renders with it", async () => {
    const requests: FileRequest[] = []
    const rocky = engine(
      {
        readFile: async (request) => {
          requests.push(request)
          return request.kind === "font" ? fontFiles("code") : null
        },
      },
      withoutCodeFont,
    )

    const result = await rocky.compile(usesCodeFont)

    expect(requests).toEqual([
      { kind: "font", family: "iosevka concrete code" },
    ])
    expect(result.diagnostics).toEqual([])
    expect(result.frames.at(-1)?.svg).toMatch(/^<svg/)
  })

  it("warns about a family the host does not have, and stops asking", async () => {
    const requests: FileRequest[] = []
    const rocky = engine(
      {
        readFile: async (request) => {
          requests.push(request)
          return null
        },
      },
      withoutCodeFont,
    )

    const first = await rocky.compile(usesCodeFont)
    const second = await rocky.compile({
      ...usesCodeFont,
      text: `${usesCodeFont.text}More text.\n`,
    })

    expect(requests).toEqual([
      { kind: "font", family: "iosevka concrete code" },
    ])
    for (const result of [first, second]) {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          severity: "warning",
          message: "unknown font family: iosevka concrete code",
        }),
      )
    }
  })
})

describe("a note compiles as one document", () => {
  it("applies set rules, numbering and references across blocks", async () => {
    const text = [
      '#set heading(numbering: "1.")',
      "",
      "= Part <part>",
      "",
      "= Part",
      "",
      "See @part.",
      "",
    ].join("\n")
    const rocky = engine()

    const result = await rocky.compile({ path: "num.typ", text, width: 600 })

    // The reference resolves to a heading in another block.
    expect(result.diagnostics).toEqual([])
    // Same source, different numbers: "1. Part" and "2. Part".
    expect(frameOf(text, result, "= Part <part>").hash).not.toBe(
      frameOf(text, result, "= Part").hash,
    )
    // Without the set rule in the first block, the heading renders unnumbered.
    const unnumbered = text.replace('#set heading(numbering: "1.")', "")
    const plain = await rocky.compile({
      path: "num.typ",
      text: unnumbered,
      width: 600,
    })
    expect(frameOf(text, result, "= Part").hash).not.toBe(
      frameOf(unnumbered, plain, "= Part").hash,
    )
  })

  it("applies show rules from an earlier block", async () => {
    const text = '#show "Rocky": set text(fill: rgb("#123456"))\n\nRocky.\n'

    const result = await engine().compile({
      path: "show.typ",
      text,
      width: 600,
    })

    expect(frameOf(text, result, "Rocky.").svg).toContain("#123456")
  })

  it("keeps rendering the rest of a note around a half-typed equation or string", async () => {
    const clean = ["= Title", "", "$ a + b $", "", "Last paragraph.", ""].join(
      "\n",
    )
    const rocky = engine()
    const before = await rocky.compile({
      path: "half.typ",
      text: clean,
      width: 600,
    })

    for (const broken of [
      clean.replace("$ a + b $", "$ a + "),
      clean.replace("$ a + b $", '#let s = "unfinished'),
    ]) {
      const result = await rocky.compile({
        path: "half.typ",
        text: broken,
        width: 600,
      })
      // The blocks around the broken one render exactly as before.
      expect(frameOf(broken, result, "= Title").svg).toBe(
        frameOf(clean, before, "= Title").svg,
      )
      expect(frameOf(broken, result, "Last paragraph.").svg).toBe(
        frameOf(clean, before, "Last paragraph.").svg,
      )
    }
  })
})

/**
 * An engine whose first instance traps on hover and, like a real one after
 * a panic, fails every call that follows.
 */
function crashingEngine(options?: EngineOptions) {
  let started = 0
  let crashed = false
  const guard = () => {
    if (crashed) throw new Error("recursive use of an object detected")
  }
  class CrashingState extends wasm.TypstState {
    override hover(): string | undefined {
      crashed = true
      throw new WebAssembly.RuntimeError("unreachable")
    }
    override compilePaged(
      ...args: Parameters<wasm.TypstState["compilePaged"]>
    ) {
      guard()
      return super.compilePaged(...args)
    }
  }
  const created = createEngine(() => {
    const { port1, port2 } = new MessageChannel()
    const module =
      started++ === 0 ? { ...wasm, TypstState: CrashingState } : wasm
    serveEngine(port2, async () => ({ module, fonts }))
    return port1
  }, options)
  engines.push(created)
  return { engine: created, started: () => started }
}

describe("crash recovery", () => {
  const crash = { path: "crash.typ", text: "Words.", pos: 1, side: 1 } as const

  it("replaces a crashed engine and answers the calls behind the crash", async () => {
    const { engine: rocky, started } = crashingEngine()
    const input = { path: "crash.typ", text: note, width: 600 }
    await rocky.configure({ theme: darkTheme })
    const before = await rocky.compile(input)

    const hover = rocky.hover(crash)
    const queued = rocky.compile(input)
    await expect(hover).rejects.toThrow("the engine crashed (unreachable)")

    // The replacement renders the same, so it has the theme as well.
    expect(await queued).toEqual(before)
    expect(await rocky.compile(input)).toEqual(before)
    expect(started()).toBe(2)
  })

  it("gives the new engine the files a note uses", async () => {
    const { engine: rocky } = crashingEngine({
      readFile: async () => new TextEncoder().encode("#let word = [Hello]"),
    })
    const input = {
      path: "crash.typ",
      text: '#import "lib.typ": word\n\n#word\n',
      width: 600,
    }
    const before = await rocky.compile(input)
    expect(before.diagnostics).toEqual([])

    await expect(rocky.hover(crash)).rejects.toThrow("crashed")
    expect(await rocky.compile(input)).toEqual(before)
  })

  it("keeps the engine when a call fails without crashing it", async () => {
    const { engine: rocky, started } = crashingEngine()
    await expect(
      rocky.configure({ theme: { ...darkTheme, text: "red" } }),
    ).rejects.toThrow("must be #rrggbb")
    expect(started()).toBe(1)
  })

  it("renders unfinished syntax in accented text without crashing", async () => {
    const rocky = engine()
    for (const text of [
      "#text([olá\n\nEquação: $notdefined$é ã\n",
      "Um texto `é\n\nMais texto.\n",
    ]) {
      const result = await rocky.compile({ path: "a.typ", text, width: 600 })
      expect(result.frames.length).toBeGreaterThan(0)
    }
  })
})

describe("language help", () => {
  it("tags the note's syntax for highlighting", async () => {
    const text = "#set text(size: 12pt)\n\nSome *bold* text.\n\n$ x^2 $\n"
    const tokens = await engine().highlight({ path: "h.typ", text })

    const tagsOf = (source: string) =>
      tokens
        .filter((token) => text.slice(token.from, token.to) === source)
        .map((token) => token.tag)
    expect(tagsOf("text")).toContain("typ-func")
    expect(tagsOf("*bold*")).toContain("typ-strong")
    expect(tagsOf("12pt")).toContain("typ-num")
    // Code and math are tagged as wholes too, so they can take the code font.
    expect(tagsOf("#set text(size: 12pt)")).toContain("typ-code")
    expect(tagsOf("$ x^2 $")).toContain("typ-equation")
  })

  it("completes Typst functions", async () => {
    const text = "Before.\n\n#tex"
    const result = await engine().complete({
      path: "c.typ",
      text,
      pos: text.length,
      explicit: false,
    })

    expect(result?.from).toBe(text.length - "tex".length)
    const textFunction = result?.options.find(({ label }) => label === "text")
    expect(textFunction?.kind).toBe("func")
    expect(textFunction?.detail).toMatch(/text/i)
  })

  it("completes a function's parameters", async () => {
    // The editor closes brackets as they are typed.
    const text = "#text()"
    const result = await engine().complete({
      path: "p.typ",
      text,
      pos: text.length - 1,
      explicit: true,
    })

    const params = result?.options.filter(({ kind }) => kind === "param")
    expect(params?.map(({ label }) => label)).toEqual(
      expect.arrayContaining(["size", "fill", "font"]),
    )
  })

  it("completes against the text as typed, not as last compiled", async () => {
    const rocky = engine()
    await rocky.compile({ path: "s.typ", text: "#let alpha = 1\n", width: 600 })

    const text = "#let alto = 1\n\n#al"
    const result = await rocky.complete({
      path: "s.typ",
      text,
      pos: text.length,
      explicit: true,
    })

    const labels = result?.options.map(({ label }) => label) ?? []
    expect(labels).toContain("alto")
    expect(labels).not.toContain("alpha")
  })

  it("documents the function under the cursor", async () => {
    const text = "#text(fill: red)[Hi]"
    const doc = await engine().hover({ path: "d.typ", text, pos: 3, side: 1 })

    expect(doc).toEqual({
      kind: "text",
      text: expect.stringMatching(/text/i),
    })
  })

  it("documents nothing in plain prose", async () => {
    const text = "Just words."
    const doc = await engine().hover({ path: "w.typ", text, pos: 3, side: 1 })

    expect(doc).toBeNull()
  })
})

describe("prose", () => {
  it("is what a note says, without its code, maths and links", async () => {
    const text = [
      "= Olá",
      "",
      'Não é *d\'água*: #link("https://a.example")[o site] #let x = "y"',
      "$ alpha $ <label>",
    ].join("\n")
    const spans = await engine().prose({ path: "p.typ", text })
    const said = spans.map(({ from, to }) => text.slice(from, to).trim())
    expect(said.filter(Boolean)).toEqual([
      "Olá",
      "Não é",
      "d'água",
      ":",
      "o site",
    ])
  })
})
