/**
 * Playwright's `test`, with two adjustments over the defaults:
 *
 * - The Typst Universe registry is stubbed so no test touches the live
 *   network. The stub serves the tarballs in
 *   `packages/engine/test-fixtures/packages/` and records what was asked for.
 *   Tests tagged `@network` opt out with `test.use({ registryMode: "live" })`.
 * - Chromium gets a persistent profile: the throwaway one that
 *   `browser.newContext()` uses reports an OPFS quota so small that seeding a
 *   vault fails with QuotaExceededError. A persistent profile gets the real
 *   quota. Each test gets its own directory, so tests stay isolated.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  chromium,
  firefox,
  test as base,
  type BrowserContextOptions,
} from "@playwright/test"

const fixtures = resolve(
  import.meta.dirname,
  "../../../packages/engine/test-fixtures/packages",
)

export type Registry = {
  /** URLs of every package download the page made, in order. */
  requested: string[]
  /** While false, downloads fail as they do offline. */
  online: boolean
}

export const test = base.extend<{
  registry: Registry
  registryMode: "stub" | "live"
  vault: void
}>({
  // Server journeys share one vault folder, so reset it between tests. OPFS
  // needs no reset: the persistent context below is already per-test.
  vault: [
    async ({ baseURL: _baseURL }, use) => {
      const vault = process.env.ROCKY_SERVER_E2E_VAULT
      if (vault) {
        rmSync(vault, { recursive: true, force: true })
        mkdirSync(vault, { recursive: true })
      }
      await use()
    },
    { auto: true },
  ],
  registryMode: ["stub", { option: true }],
  registry: [
    async ({ context, registryMode }, use) => {
      const registry: Registry = { requested: [], online: true }
      if (registryMode === "stub") {
        await context.route("https://packages.typst.org/**", (route) => {
          const url = new URL(route.request().url())
          registry.requested.push(url.href)
          if (!registry.online) return route.abort("internetdisconnected")
          const file = join(fixtures, url.pathname)
          const headers = { "access-control-allow-origin": "*" }
          if (!file.startsWith(fixtures) || !existsSync(file))
            return route.fulfill({ status: 404, headers, body: "Not Found" })
          return route.fulfill({
            status: 200,
            headers: { ...headers, "content-type": "application/gzip" },
            body: readFileSync(file),
          })
        })
      }
      await use(registry)
    },
    { auto: true },
  ],
  // Each option is taken from the built-in fixture of the same name, which
  // merges it over the device, project and `test.use()` scopes — so a spec
  // that raises its viewport or switches on touch keeps doing so here, where
  // reading the project's `use` alone would drop those overrides. The browser
  // is launched per test rather than through the built-in `browser` fixture,
  // whose lazy start would double the browser processes on busy machines.
  context: async (
    {
      acceptDownloads,
      baseURL,
      bypassCSP,
      clientCertificates,
      colorScheme,
      contrast,
      deviceScaleFactor,
      extraHTTPHeaders,
      forcedColors,
      geolocation,
      hasTouch,
      httpCredentials,
      ignoreHTTPSErrors,
      isMobile,
      javaScriptEnabled,
      locale,
      offline,
      permissions,
      proxy,
      reducedMotion,
      screen,
      serviceWorkers,
      storageState,
      timezoneId,
      userAgent,
      viewport,
      headless,
      browserName,
    },
    use,
  ) => {
    const options: BrowserContextOptions = Object.fromEntries(
      Object.entries({
        acceptDownloads,
        baseURL,
        bypassCSP,
        clientCertificates,
        colorScheme,
        contrast,
        deviceScaleFactor,
        extraHTTPHeaders,
        forcedColors,
        geolocation,
        hasTouch,
        httpCredentials,
        ignoreHTTPSErrors,
        isMobile,
        javaScriptEnabled,
        locale,
        offline,
        permissions,
        proxy,
        reducedMotion,
        screen,
        serviceWorkers,
        storageState,
        timezoneId,
        userAgent,
        viewport,
      }).filter(([, value]) => value !== undefined),
    ) as BrowserContextOptions
    const dir = mkdtempSync(join(tmpdir(), "rocky-e2e-"))
    const context =
      browserName === "firefox"
        ? await firefox.launchPersistentContext(dir, { ...options, headless })
        : await chromium.launchPersistentContext(dir, {
            ...options,
            headless,
          })
    try {
      await use(context)
    } finally {
      await context.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
})

export { expect } from "@playwright/test"
