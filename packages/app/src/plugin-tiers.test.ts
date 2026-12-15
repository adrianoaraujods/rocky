import { describe, expect, it } from "vitest"

import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  type PluginManifest,
  pluginAvailability,
  validatePluginManifest,
} from "./plugins.ts"

const base = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "declarative",
  permissions: [],
}

function manifest(
  overrides: Record<string, unknown>,
  contributes: Record<string, unknown> = {},
) {
  return {
    ...base,
    ...overrides,
    contributes: { documentTypes: [], ...contributes },
  }
}

const frameType = {
  id: "board",
  name: "Board",
  extensions: [".board"],
  note: false,
  view: "frame",
}

describe("plugin availability (ADR-0029)", () => {
  const demo = validatePluginManifest(manifest({}))

  it("lets a matching plugin be turned on", () => {
    expect(pluginAvailability(demo, "web")).toEqual({ ok: true })
  })

  it("lists a plugin for another API version but refuses to turn it on", () => {
    const future = validatePluginManifest(manifest({ apiVersion: 2 }))
    expect(pluginAvailability(future, "web")).toEqual({
      ok: false,
      reason: expect.stringContaining("plugin API version 2"),
    })
  })

  it("lists a plugin for other platforms but refuses to turn it on", () => {
    const desktopOnly = validatePluginManifest(
      manifest({ platforms: ["desktop"] }),
    )
    expect(pluginAvailability(desktopOnly, "desktop")).toEqual({ ok: true })
    expect(pluginAvailability(desktopOnly, "web")).toEqual({
      ok: false,
      reason: expect.stringMatching(/desktop.*not.*web/i),
    })
  })

  it("lists a trusted-worker plugin but refuses to turn it on", () => {
    const worker = validatePluginManifest(manifest({ tier: "trusted-worker" }))
    expect(pluginAvailability(worker, "desktop")).toEqual({
      ok: false,
      reason: expect.stringContaining("trusted-worker"),
    })
  })
})

describe("what each tier may contribute", () => {
  it("lets a data plugin carry files only", () => {
    expect(() =>
      validatePluginManifest(manifest({ tier: "data" })),
    ).not.toThrow()
    expect(() =>
      validatePluginManifest(
        manifest(
          { tier: "data" },
          { commands: [{ id: "demo.go", title: "Go" }] },
        ),
      ),
    ).toThrow(/data plugin.*cannot contribute commands/)
  })

  it("keeps the frame view for sandboxed-ui plugins", () => {
    expect(() =>
      validatePluginManifest(manifest({}, { documentTypes: [frameType] })),
    ).toThrow(/view "frame" needs the sandboxed-ui tier/)
    const sandboxed = validatePluginManifest(
      manifest({ tier: "sandboxed-ui" }, { documentTypes: [frameType] }),
    )
    expect(sandboxed.contributes.documentTypes[0]?.view).toBe("frame")
  })

  it("shows a sandboxed-ui plugin's tools and files only in its own frame", () => {
    expect(() =>
      validatePluginManifest(
        manifest(
          { tier: "sandboxed-ui" },
          {
            tools: [
              { id: "toc", name: "Toc", defaultEdge: "left", view: "toc" },
            ],
          },
        ),
      ),
    ).toThrow(/sandboxed-ui plugin.*view "frame"/)
  })

  it("reads the entry page of a sandboxed-ui plugin", () => {
    const parsed = validatePluginManifest(
      manifest({ tier: "sandboxed-ui", entry: "ui/app.html" }),
    )
    expect(parsed.entry).toBe("ui/app.html")
    expect(
      validatePluginManifest(manifest({ tier: "sandboxed-ui" })).entry,
    ).toBeUndefined()
  })

  it("accepts an entry only for sandboxed-ui, inside the plugin folder", () => {
    expect(() =>
      validatePluginManifest(manifest({ entry: "index.html" })),
    ).toThrow(/entry.*sandboxed-ui/)
    for (const entry of [
      "../x.html",
      "/etc/x.html",
      "a\\b.html",
      "a//b.html",
    ]) {
      expect(() =>
        validatePluginManifest(manifest({ tier: "sandboxed-ui", entry })),
      ).toThrow(/entry must be a path inside the plugin folder/)
    }
  })

  it("reads network permissions as a list of hosts", () => {
    const parsed = validatePluginManifest(
      manifest({
        tier: "sandboxed-ui",
        permissions: ["network:api.example.com,*.cdn.example.com:8443"],
      }),
    )
    expect(parsed.permissions).toEqual([
      "network:api.example.com,*.cdn.example.com:8443",
    ])
    for (const permission of [
      "network:",
      "network:https://api.example.com",
      "network:a b",
      "network:*",
      "network:exam;ple.com",
    ]) {
      expect(() =>
        validatePluginManifest(
          manifest({ tier: "sandboxed-ui", permissions: [permission] }),
        ),
      ).toThrow(/permissions\[0\]/)
    }
  })
})

describe("document types of plugins that are on", () => {
  const mine = validatePluginManifest(
    manifest(
      { id: "mine" },
      {
        documentTypes: [
          {
            id: "json5",
            name: "JSON, mine",
            extensions: [".json"],
            note: false,
            view: "code",
          },
        ],
      },
    ),
  )
  const plugins: PluginManifest[] = [...BUILT_IN_PLUGINS, mine]

  it("takes the first plugin's type by default", () => {
    expect(documentTypeAt(plugins, "a.json")?.pluginId).toBe("code")
  })

  it("skips a plugin that is off, so the next one claims the extension", () => {
    expect(
      documentTypeAt(plugins, "a.json", (id) => id !== "code")?.pluginId,
    ).toBe("mine")
    expect(
      documentTypeAt(plugins, "a.json", (id) => id === "image"),
    ).toBeUndefined()
  })
})
