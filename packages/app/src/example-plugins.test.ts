import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  parsePluginManifest,
  pluginAvailability,
} from "./plugins.ts"
import { buildRegistry } from "./registry.ts"

const examples = resolve(import.meta.dirname, "../../../examples/plugins")
const manifest = (id: string) =>
  parsePluginManifest(
    readFileSync(resolve(examples, id, "rocky-plugin.json"), "utf8"),
  )

describe("the example plugins", () => {
  it("nfo-viewer maps an extension to a built-in view and adds a command", () => {
    const nfo = manifest("nfo-viewer")
    expect(nfo.tier).toBe("declarative")
    expect(pluginAvailability(nfo, "web")).toEqual({ ok: true })
    expect(
      documentTypeAt([...BUILT_IN_PLUGINS, nfo], "info/readme.NFO"),
    ).toMatchObject({
      pluginId: "nfo-viewer",
      view: "code",
    })
    const registry = buildRegistry([...BUILT_IN_PLUGINS, nfo], ["nfo-viewer"])
    expect(registry.commands.map((command) => command.id)).toContain(
      "nfo-viewer.find",
    )
  })

  it("vault-peek is a sandboxed-ui plugin with a tool in a frame", () => {
    const peek = manifest("vault-peek")
    expect(peek.tier).toBe("sandboxed-ui")
    expect(peek.permissions).toEqual(["vault:read"])
    expect(peek.contributes.tools?.[0]).toMatchObject({ view: "frame" })
  })
})
