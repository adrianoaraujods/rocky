/**
 * Playwright's `test`, with the Typst Universe registry stubbed so no test
 * touches the live network. The stub serves the tarballs in
 * `packages/engine/test-fixtures/packages/` and records what was asked for.
 * Tests tagged `@network` opt out with `test.use({ registryMode: "live" })`.
 */
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { test as base } from "@playwright/test"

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
}>({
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
})

export { expect } from "@playwright/test"
