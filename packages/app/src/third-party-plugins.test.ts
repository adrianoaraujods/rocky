import type { PluginFolder } from "@rocky/client"
import { describe, expect, it } from "vitest"

import { BUILT_IN_PLUGINS } from "./plugins.ts"
import { loadInstalledPlugins } from "./third-party-plugins.ts"

const manifest = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "demo",
    name: "Demo",
    version: "1.0.0",
    apiVersion: 1,
    platforms: ["desktop", "web", "android"],
    tier: "declarative",
    permissions: [],
    contributes: { documentTypes: [] },
    ...overrides,
  })

const load = (folders: PluginFolder[]) =>
  loadInstalledPlugins({ listPlugins: async () => folders }, BUILT_IN_PLUGINS)

describe("third-party plugins in the vault (ADR-0029)", () => {
  it("validates each folder's manifest before anything is used", async () => {
    const installed = await load([{ id: "demo", manifest: manifest() }])

    expect(installed).toHaveLength(1)
    expect(installed[0]).toMatchObject({
      folder: "demo",
      manifest: { id: "demo", name: "Demo", tier: "declarative" },
    })
    expect(installed[0]?.error).toBeUndefined()
  })

  it("lists a plugin with a broken manifest, with the problem", async () => {
    const installed = await load([
      { id: "broken", manifest: "{ not json" },
      { id: "empty", manifest: null },
      { id: "wrong", manifest: manifest({ tier: "fully-trusted" }) },
    ])

    expect(installed.map((plugin) => plugin.manifest)).toEqual([
      undefined,
      undefined,
      undefined,
    ])
    expect(installed[0]?.error).toMatch(/invalid JSON/)
    expect(installed[1]?.error).toMatch(/no rocky-plugin\.json/)
    expect(installed[2]?.error).toMatch(/tier must be one of/)
  })

  it("requires the manifest id to be the folder's name", async () => {
    const [plugin] = await load([
      { id: "other-name", manifest: manifest({ id: "demo" }) },
    ])

    expect(plugin?.manifest).toBeUndefined()
    expect(plugin?.error).toMatch(/id "demo".*folder "other-name"/)
  })

  it("never lets a vault's plugin take a built-in plugin's id", async () => {
    for (const id of ["core", "image", "code"]) {
      const [plugin] = await load([{ id, manifest: manifest({ id }) }])

      expect(plugin?.manifest, id).toBeUndefined()
      expect(plugin?.error).toMatch(/built-in plugin/)
    }
  })

  it("keeps note types for built-in plugins", async () => {
    const [plugin] = await load([
      {
        id: "demo",
        manifest: manifest({
          contributes: {
            documentTypes: [
              {
                id: "wiki",
                name: "Wiki",
                extensions: [".wiki"],
                note: true,
                view: "code",
              },
            ],
          },
        }),
      },
    ])

    expect(plugin?.manifest).toBeUndefined()
    expect(plugin?.error).toMatch(/note/)
  })
})
