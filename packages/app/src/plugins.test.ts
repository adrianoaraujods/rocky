import { describe, expect, it } from "vitest"

import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  parsePluginManifest,
  validatePluginManifest,
} from "./plugins.ts"
import imageManifest from "./plugins/image/rocky-plugin.json"

describe("plugin manifests (ADR-0029)", () => {
  it("loads the built-in Image manifest through the shared contract", () => {
    expect(BUILT_IN_PLUGINS).toHaveLength(1)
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
