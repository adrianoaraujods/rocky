/**
 * Typst Universe packages: `createPackageReader` downloads `@preview/...`
 * tarballs from the registry and caches them, and the engine renders notes
 * that import them when the host answers package requests with it. The
 * registry is a stub serving a real package tarball (showybox, MIT).
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import * as wasm from "../wasm/rocky_engine.js"
import {
  createEngine,
  createPackageReader,
  type Engine,
  type PackageCache,
} from "./index.ts"
import { serveEngine } from "./serve.ts"

const pkg = resolve(import.meta.dirname, "..")

wasm.initSync({ module: readFileSync(join(pkg, "wasm/rocky_engine_bg.wasm")) })

const fonts = ["text", "code", "math"].flatMap((family) =>
  readdirSync(join(pkg, "fonts", family))
    .filter((file) => /\.(ttf|otf)$/.test(file))
    .map((file) => readFileSync(join(pkg, "fonts", family, file))),
)
const registry = "https://packages.typst.org"
const showyboxUrl = `${registry}/preview/showybox-2.0.4.tar.gz`
const showybox = new Uint8Array(
  readFileSync(
    join(pkg, "test-fixtures/packages/preview/showybox-2.0.4.tar.gz"),
  ),
)

/** A registry stub that serves showybox and records every request. */
function stubRegistry(respond?: (url: string) => Response | Promise<never>) {
  const requested: string[] = []
  const fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input)
    requested.push(url)
    if (respond) return respond(url)
    if (url === showyboxUrl) return new Response(showybox)
    return new Response("Not Found", { status: 404 })
  }
  return { fetch: fetch as typeof globalThis.fetch, requested }
}

/** An in-memory cache, standing in for the browser's Cache Storage. */
function memoryCache(): PackageCache & { entries: Map<string, Uint8Array> } {
  const entries = new Map<string, Uint8Array>()
  return {
    entries,
    get: async (url) => entries.get(url),
    put: async (url, bytes) => {
      entries.set(url, bytes)
    },
  }
}

describe("createPackageReader", () => {
  it("downloads a @preview package from the Typst Universe registry", async () => {
    const { fetch, requested } = stubRegistry()
    const read = createPackageReader({ fetch, cache: memoryCache() })

    const bytes = await read("@preview/showybox:2.0.4")

    expect(requested).toEqual([showyboxUrl])
    expect(bytes).toEqual(showybox)
  })

  it("serves a package from the cache without downloading it again", async () => {
    const cache = memoryCache()
    const first = stubRegistry()
    await createPackageReader({ fetch: first.fetch, cache })(
      "@preview/showybox:2.0.4",
    )

    // A new reader over the same cache, as after reloading the app.
    const second = stubRegistry()
    const bytes = await createPackageReader({ fetch: second.fetch, cache })(
      "@preview/showybox:2.0.4",
    )

    expect(bytes).toEqual(showybox)
    expect(second.requested).toEqual([])
  })

  it("answers null for a package the registry does not have, and caches nothing", async () => {
    const cache = memoryCache()
    const { fetch } = stubRegistry()

    const bytes = await createPackageReader({ fetch, cache })(
      "@preview/absent:0.1.0",
    )

    expect(bytes).toBeNull()
    expect(cache.entries.size).toBe(0)
  })

  it("answers null when offline, and downloads once back online", async () => {
    const cache = memoryCache()
    let online = false
    const { fetch, requested } = stubRegistry((url) =>
      online
        ? new Response(url === showyboxUrl ? showybox : null)
        : Promise.reject(new TypeError("Failed to fetch")),
    )
    const read = createPackageReader({ fetch, cache })

    expect(await read("@preview/showybox:2.0.4")).toBeNull()
    online = true
    expect(await read("@preview/showybox:2.0.4")).toEqual(showybox)
    expect(requested).toEqual([showyboxUrl, showyboxUrl])
  })

  it("only knows the @preview namespace", async () => {
    const { fetch, requested } = stubRegistry()

    const bytes = await createPackageReader({ fetch })("@local/mine:0.1.0")

    expect(bytes).toBeNull()
    expect(requested).toEqual([])
  })
})

describe("a note importing a package", () => {
  const engines: Engine[] = []
  afterEach(() => {
    for (const created of engines.splice(0)) created.dispose()
  })

  function engineWith(read: (spec: string) => Promise<Uint8Array | null>) {
    const { port1, port2 } = new MessageChannel()
    serveEngine(port2, async () => ({ module: wasm, fonts }))
    const created = createEngine(() => port1, {
      readFile: async (request) =>
        request.kind === "package" ? read(request.spec) : null,
    })
    engines.push(created)
    return created
  }

  const note = {
    path: "packages.typ",
    text: [
      '#import "@preview/showybox:2.0.4": showybox',
      "",
      "#showybox(title: [From Typst Universe])[A box from a package.]",
      "",
    ].join("\n"),
    width: 600,
  }

  it("renders once the host downloads the package", async () => {
    const { fetch } = stubRegistry()
    const rocky = engineWith(createPackageReader({ fetch }))

    const result = await rocky.compile(note)

    expect(result.diagnostics).toEqual([])
    const [box] = result.frames
    expect(note.text.slice(box!.from, box!.to)).toMatch(/^#showybox/)
    expect(box!.svg).toMatch(/^<svg/)
  })

  it("reports a package that could not be downloaded", async () => {
    const { fetch } = stubRegistry(() =>
      Promise.reject(new TypeError("Failed to fetch")),
    )
    const rocky = engineWith(createPackageReader({ fetch }))

    const result = await rocky.compile(note)

    expect(result.diagnostics.map((d) => d.severity)).toContain("error")
  })
})
