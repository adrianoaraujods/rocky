/**
 * Typst Universe packages (`@preview/...`): downloaded from the registry on
 * first use and kept in a cache, so a package is fetched once per device.
 */

/** Where downloaded package tarballs are kept, keyed by their URL. */
export type PackageCache = {
  get(url: string): Promise<Uint8Array | undefined>
  put(url: string, bytes: Uint8Array): Promise<void>
}

export type PackageReaderOptions = {
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch
  /** Without one, every call downloads the package. */
  cache?: PackageCache
  /** Defaults to `https://packages.typst.org`. */
  registry?: string
}

/**
 * Answers a package spec such as `@preview/showybox:2.0.4` with the
 * package's `.tar.gz` bytes, or `null` when it can't be had (unknown
 * package, other namespace, offline).
 */
export type PackageReader = (spec: string) => Promise<Uint8Array | null>

export const TYPST_UNIVERSE = "https://packages.typst.org"

const SPEC = /^@preview\/([a-z0-9-]+):(\d+\.\d+\.\d+)$/

export function createPackageReader({
  fetch: download = (input, init) => fetch(input, init),
  cache,
  registry = TYPST_UNIVERSE,
}: PackageReaderOptions = {}): PackageReader {
  return async (spec) => {
    const match = SPEC.exec(spec)
    if (!match) return null
    const [, name, version] = match
    const url = `${registry}/preview/${name}-${version}.tar.gz`

    const cached = await cache?.get(url)
    if (cached) return cached

    let response: Response
    try {
      response = await download(url)
    } catch {
      // Offline or blocked: the engine reports the import as an error, and
      // the next compile asks again.
      return null
    }
    if (!response.ok) return null
    const bytes = new Uint8Array(await response.arrayBuffer())
    // Package versions are immutable, so a cached tarball never goes stale.
    await cache?.put(url, bytes)
    return bytes
  }
}
