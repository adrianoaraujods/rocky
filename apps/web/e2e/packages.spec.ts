import type { Page } from "@playwright/test"

import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(90_000)
// The editor only draws what is near the viewport. A tall one holds the whole
// note, so the package's box is among the frames compared.
test.use({ viewport: { width: 1280, height: 4000 } })

const showybox = "https://packages.typst.org/preview/showybox-2.0.4.tar.gz"

/** The sample note's rendered frames, once they are on screen. */
async function renderedNote(page: Page): Promise<string[]> {
  const frames = page
    .getByRole("article", { name: "Welcome to Rocky" })
    .getByRole("figure", { name: "Rendered Typst" })
  await expect(frames.first()).toBeVisible({ timeout: 60_000 })
  return frames.evaluateAll((all) => all.map((frame) => frame.innerHTML))
}

test("the sample note renders a Typst Universe package, downloaded once", async ({
  page,
  registry,
}) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  const first = await renderedNote(page)
  expect(registry.requested).toEqual([showybox])

  await page.reload()
  const reloaded = await renderedNote(page)

  // The package came from the cache: same output, no second download.
  expect(reloaded).toEqual(first)
  expect(registry.requested).toEqual([showybox])
})

test("the sample note renders without the package when offline, and with it once online", async ({
  page,
  registry,
}) => {
  await page.emulateMedia({ colorScheme: "light" })
  registry.online = false
  await page.goto("/")
  const offline = await renderedNote(page)
  expect(offline.length).toBeGreaterThanOrEqual(5)
  expect(registry.requested).toEqual([showybox])

  registry.online = true
  await page.reload()
  const online = await renderedNote(page)

  // The failed download was not cached: back online, the package is fetched
  // and its box adds output the offline render lacked.
  expect(registry.requested).toEqual([showybox, showybox])
  expect(online).not.toEqual(offline)
})

test.describe("against the live registry", { tag: "@network" }, () => {
  test.use({ registryMode: "live" })

  test("a package is downloaded from Typst Universe, then served from the cache", async ({
    page,
  }) => {
    const downloads: string[] = []
    page.on("request", (request) => {
      if (request.url().startsWith("https://packages.typst.org/"))
        downloads.push(request.url())
    })
    await page.emulateMedia({ colorScheme: "light" })
    await page.goto("/")
    const first = await renderedNote(page)
    expect(downloads).toEqual([showybox])

    await page.reload()
    expect(await renderedNote(page)).toEqual(first)
    expect(downloads).toEqual([showybox])
  })
})
