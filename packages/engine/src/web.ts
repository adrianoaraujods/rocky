/**
 * The engine for browsers and webviews: `rocky-engine` in a module Web
 * Worker. Bundlers that understand `new URL(..., import.meta.url)` workers
 * (Vite) bundle the worker, the WASM and the fonts.
 */
import { createEngine, createPdfExporter } from "./client.ts"
import type { PackageCache } from "./packages.ts"
import type { Port } from "./protocol.ts"
import type { Engine, EngineOptions, PdfExporter } from "./types.ts"

export function createWebEngine(options?: EngineOptions): Engine {
  return createEngine(openWorker, options)
}

/** Makes PDFs, each in a worker of its own, which starts with the export. */
export function createWebPdfExporter(options?: EngineOptions): PdfExporter {
  return createPdfExporter(openWorker, options)
}

function openWorker(): Port {
  return new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
    name: "rocky-engine",
  })
}

const PACKAGE_CACHE = "rocky-packages"

/**
 * Keeps downloaded packages in the browser's Cache Storage, so they survive
 * reloads. Where Cache Storage is missing or refused (private windows, some
 * webviews), nothing is cached and packages are downloaded again.
 */
export function browserPackageCache(): PackageCache {
  let opened: Promise<Cache | undefined> | undefined
  const open = () => {
    opened ??=
      typeof caches === "undefined"
        ? Promise.resolve(undefined)
        : caches.open(PACKAGE_CACHE).catch(() => undefined)
    return opened
  }

  return {
    async get(url) {
      const response = await (await open())?.match(url)
      return response ? new Uint8Array(await response.arrayBuffer()) : undefined
    },
    async put(url, bytes) {
      try {
        await (await open())?.put(
          url,
          // Copied into a plain ArrayBuffer, which a Response body requires.
          new Response(new Uint8Array(bytes), {
            headers: { "content-type": "application/gzip" },
          }),
        )
      } catch {
        // Out of quota or refused: the package still renders this session.
      }
    },
  }
}
