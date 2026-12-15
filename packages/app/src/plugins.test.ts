import { describe, expect, it } from "vitest"

import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  parsePluginManifest,
  pluginEnabled,
  validatePluginManifest,
} from "./plugins.ts"
import imageManifest from "./plugins/image/rocky-plugin.json"

describe("plugin manifests (ADR-0029)", () => {
  it("loads the built-in Image manifest through the shared contract", () => {
    expect(BUILT_IN_PLUGINS.map((plugin) => plugin.id)).toEqual([
      "image",
      "code",
      "markdown",
    ])
    expect(imageManifest.id).toBe("image")
    expect(imageManifest.tier).toBe("declarative")
    expect(imageManifest.permissions).toEqual(["vault:read"])
    expect(documentTypeAt(BUILT_IN_PLUGINS, "Assets/photo.PNG")).toMatchObject({
      id: "image",
      note: false,
      view: "image",
    })
    for (const path of [
      "photo.jpg",
      "photo.jpeg",
      "photo.gif",
      "photo.webp",
      "icon.svg",
    ]) {
      expect(documentTypeAt(BUILT_IN_PLUGINS, path)?.id).toBe("image")
    }
    expect(documentTypeAt(BUILT_IN_PLUGINS, "note.typ")).toBeUndefined()
    expect(documentTypeAt(BUILT_IN_PLUGINS, ".png")).toBeUndefined()
  })

  it("loads the built-in Code manifest: code and text files, never notes", () => {
    const code = BUILT_IN_PLUGINS.find((plugin) => plugin.id === "code")
    expect(code?.tier).toBe("declarative")
    expect(code?.permissions).toEqual(["vault:read", "vault:write"])
    expect(code?.contributes.commands?.[0]).toMatchObject({
      id: "code.open-as-source",
    })
    for (const path of [
      "main.rs",
      "src/app.TSX",
      "notes.txt",
      "config.yaml",
      "deploy.sh",
      "index.html",
      "data.json",
    ]) {
      expect(documentTypeAt(BUILT_IN_PLUGINS, path)).toMatchObject({
        id: "code",
        pluginId: "code",
        note: false,
        view: "code",
      })
    }
    // Typst notes keep their own editor; Markdown waits for its own plugin.
    expect(documentTypeAt(BUILT_IN_PLUGINS, "note.typ")).toBeUndefined()
    // Markdown belongs to its own plugin, not the code plugin.
    expect(documentTypeAt(BUILT_IN_PLUGINS, "note.md")?.pluginId).toBe(
      "markdown",
    )
  })

  it("rejects malformed JSON with a readable manifest error", () => {
    expect(() => parsePluginManifest("{ not json")).toThrow(
      /rocky-plugin\.json: invalid JSON/i,
    )
  })

  it("rejects invalid fields with their manifest paths", () => {
    expect(() => validatePluginManifest({})).toThrow(
      "rocky-plugin.json: id must be a non-empty string",
    )
    expect(() =>
      validatePluginManifest({
        ...imageManifest,
        tier: "fully-trusted",
      }),
    ).toThrow(/rocky-plugin\.json: tier must be one of .*trusted-worker/)
    expect(() =>
      validatePluginManifest({
        ...imageManifest,
        contributes: {
          documentTypes: [
            {
              id: "image",
              name: "Image",
              extensions: ["png"],
              note: false,
              view: "image",
            },
          ],
        },
      }),
    ).toThrow(/contributes\.documentTypes\[0\]\.extensions\[0\].*leading dot/)
    expect(() =>
      validatePluginManifest({ ...imageManifest, permissions: ["vault:*"] }),
    ).toThrow(/permissions\[0\].*unsupported permission/)
  })
})

describe("the Markdown plugin (ADR-0031)", () => {
  it("registers .md as a note document type shown in the code editor, off by default", () => {
    const markdown = BUILT_IN_PLUGINS.find((plugin) => plugin.id === "markdown")
    expect(markdown?.permissions).toEqual(["vault:read", "vault:write"])
    expect(documentTypeAt(BUILT_IN_PLUGINS, "Work/Ideas.MD")).toMatchObject({
      id: "markdown",
      pluginId: "markdown",
      note: true,
      view: "code",
    })
    expect(documentTypeAt(BUILT_IN_PLUGINS, ".md")).toBeUndefined()
    expect(pluginEnabled(undefined, "markdown")).toBe(false)
    expect(pluginEnabled(["markdown"], "markdown")).toBe(true)
  })

  it("matches the extension the vault core registers for the Markdown type", () => {
    const markdown = BUILT_IN_PLUGINS.find((plugin) => plugin.id === "markdown")
    expect(markdown?.contributes.documentTypes[0]?.extensions).toEqual([".md"])
  })
})
