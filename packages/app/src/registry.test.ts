import { describe, expect, it } from "vitest"

import {
  CORE_PLUGIN_ID,
  type PluginManifest,
  validatePluginManifest,
} from "./plugins.ts"
import { buildRegistry } from "./registry.ts"
import { shortcutLabel } from "./shortcut-keys.ts"

function plugin(
  id: string,
  contributes: Record<string, unknown> = {},
  apiVersion = 1,
): PluginManifest {
  return validatePluginManifest({
    id,
    name: id,
    version: "1.0.0",
    apiVersion,
    platforms: ["desktop", "web", "android"],
    tier: "declarative",
    permissions: [],
    contributes: { documentTypes: [], ...contributes },
  })
}

const core = plugin(CORE_PLUGIN_ID, {
  tools: [
    {
      id: "files",
      name: "Files",
      defaultEdge: "left",
      view: "files",
      extra: { title: "New file tree" },
    },
  ],
  commands: [{ id: "quick-open", title: "Quick open" }],
  keybindings: [{ command: "quick-open", key: "Mod+O" }],
})

const outline = plugin("outline", {
  tools: [
    { id: "outline", name: "Outline", defaultEdge: "right", view: "toc" },
  ],
  commands: [
    { id: "outline.focus", title: "Focus outline", runs: "show-tool" },
  ],
  keybindings: [{ command: "outline.focus", key: "Mod+Shift+O" }],
  settings: [
    { key: "outline.deep", type: "boolean", title: "Deep", default: false },
  ],
})

const keysOf = (
  own: Parameters<typeof buildRegistry>[2],
  plugins = [core, outline],
  enabled = ["outline"],
) =>
  Object.fromEntries(
    buildRegistry(plugins, enabled, own).keybindings.map((binding) => [
      binding.command,
      binding.key,
    ]),
  )

describe("plugin registry (ADR-0029)", () => {
  it("always registers the core plugin's contributions", () => {
    const registry = buildRegistry([core, outline], [])
    expect(registry.tools.map((tool) => tool.id)).toEqual(["files"])
    expect(registry.tools[0]).toMatchObject({
      pluginId: "core",
      defaultEdge: "left",
      view: "files",
    })
  })

  it("registers an enabled plugin's tools, commands, keybindings and settings", () => {
    const registry = buildRegistry([core, outline], ["outline"])
    expect(registry.tools.map((tool) => [tool.id, tool.defaultEdge])).toEqual([
      ["files", "left"],
      ["outline", "right"],
    ])
    expect(registry.commands.map((command) => command.id)).toContain(
      "outline.focus",
    )
    expect(
      registry.keybindings.find(
        (binding) => binding.command === "outline.focus",
      ),
    ).toMatchObject({ key: "Mod+Shift+O", runs: "show-tool", scope: "app" })
    expect(registry.settings.map((setting) => setting.key)).toEqual([
      "outline.deep",
    ])
  })

  it("drops a plugin's contributions when it is off or needs another API", () => {
    expect(
      buildRegistry([core, outline], ["code"]).tools.map((tool) => tool.id),
    ).toEqual(["files"])
    const future = plugin(
      "future",
      { tools: [{ id: "x", name: "X", defaultEdge: "top", view: "toc" }] },
      2,
    )
    expect(
      buildRegistry([core, future], ["future"]).tools.map((tool) => tool.id),
    ).toEqual(["files"])
  })

  it("uses the default plugins when the vault has no list yet", () => {
    const image = plugin("image", {
      tools: [
        { id: "gallery", name: "Gallery", defaultEdge: "top", view: "toc" },
      ],
    })
    expect(
      buildRegistry([core, image], undefined).tools.map((tool) => tool.id),
    ).toEqual(["files", "gallery"])
  })

  it("gives every tool a show command and, when it has one, a new-instance command", () => {
    const registry = buildRegistry([core], [])
    expect(registry.commands.map((command) => command.title)).toEqual([
      "Quick open",
      "Show Files",
      "New file tree",
    ])
    expect(
      registry.commands.find((c) => c.title === "Show Files"),
    ).toMatchObject({ runs: "show-tool:files" })
    expect(
      registry.commands.find((c) => c.title === "New file tree"),
    ).toMatchObject({ runs: "new-tool-instance:files" })
  })

  it("keeps the first of two contributions with the same id, key or shortcut", () => {
    const clash = plugin("clash", {
      tools: [{ id: "files", name: "Other", defaultEdge: "top", view: "toc" }],
      commands: [{ id: "quick-open", title: "Another" }],
      keybindings: [{ command: "quick-open", key: "Mod+O" }],
    })
    const registry = buildRegistry([core, clash], ["clash"])
    expect(registry.tools).toHaveLength(1)
    expect(registry.tools[0].name).toBe("Files")
    expect(
      registry.commands.filter((command) => command.id === "quick-open"),
    ).toHaveLength(1)
    expect(registry.keybindings).toHaveLength(1)
  })

  it("ignores a keybinding whose command is not registered", () => {
    const stray = plugin("stray", {
      keybindings: [{ command: "nowhere", key: "Mod+Y" }],
    })
    expect(buildRegistry([core, stray], ["stray"]).keybindings).toEqual([
      expect.objectContaining({ command: "quick-open" }),
    ])
  })

  it("registers nothing from a trusted-worker plugin, even one listed as on", () => {
    const worker = validatePluginManifest({
      id: "worker",
      name: "Worker",
      version: "1.0.0",
      apiVersion: 1,
      platforms: ["desktop"],
      tier: "trusted-worker",
      permissions: [],
      contributes: {
        documentTypes: [],
        commands: [{ id: "worker.go", title: "Go" }],
      },
    })
    expect(
      buildRegistry([core, worker], ["worker"]).commands.map((c) => c.id),
    ).not.toContain("worker.go")
  })

  it("names a command's shortcut for display", () => {
    expect(shortcutLabel("Mod+O")).toBe("Ctrl+O")
    expect(shortcutLabel("Mod+Shift+Alt+g")).toBe("Ctrl+Shift+Alt+G")
    const registry = buildRegistry([core], [])
    expect(registry.commands[0].shortcut).toBe("Ctrl+O")
  })

  describe("with the user's own shortcuts", () => {
    it("gives any command a shortcut, also one that had none", () => {
      expect(
        keysOf({
          shortcuts: { "quick-open": "Alt+J", "show-tool:files": "F6" },
        }),
      ).toEqual({
        "quick-open": "Alt+J",
        "show-tool:files": "F6",
        "outline.focus": "Mod+Shift+O",
      })
    })

    it("tells a removed shortcut from one that was not changed", () => {
      const registry = buildRegistry([core], [], {
        shortcuts: { "quick-open": null },
      })
      expect(registry.keybindings).toEqual([])
      expect(registry.commands[0].shortcut).toBeUndefined()
    })

    it("keeps the choices of sidebarShortcuts, and lets shortcuts win", () => {
      const older = { sidebarShortcuts: { "quick-open": "Mod+J" } }
      expect(keysOf(older)["quick-open"]).toBe("Mod+J")
      expect(
        keysOf({ ...older, shortcuts: { "quick-open": "Mod+U" } })[
          "quick-open"
        ],
      ).toBe("Mod+U")
    })

    it("puts the user's choice before what a plugin turned on later brings", () => {
      const own = { shortcuts: { "quick-open": "Mod+Shift+O" } }
      expect(keysOf(own)).toEqual({ "quick-open": "Mod+Shift+O" })
      // And a shortcut of one that is off counts for nothing.
      expect(
        keysOf({ shortcuts: { "outline.focus": "Mod+O" } }, undefined, []),
      ).toEqual({ "quick-open": "Mod+O" })
    })

    it("ignores what is no shortcut, and the second of two that are the same", () => {
      expect(keysOf({ shortcuts: { "quick-open": "Delete" } })).toMatchObject({
        "quick-open": "Mod+O",
      })
      expect(
        keysOf({ shortcuts: { "quick-open": "F6", "outline.focus": "F6" } }),
      ).toEqual({ "quick-open": "F6", "outline.focus": "Mod+Shift+O" })
    })
  })

  it("offers a choice's options only while the plugin they require is on", () => {
    const withChoice = plugin(CORE_PLUGIN_ID, {
      settings: [
        {
          key: "defaultNoteType",
          type: "choice",
          title: "Default note type",
          default: "typst",
          options: [
            { value: "typst", label: "Typst" },
            { value: "markdown", label: "Markdown", requires: "markdown" },
          ],
        },
      ],
    })
    const markdown = plugin("markdown")

    const on = buildRegistry([withChoice, markdown], ["markdown"])
    expect(on.settings).toHaveLength(1)
    expect(on.settings[0]).toMatchObject({
      options: [{ value: "typst" }, { value: "markdown" }],
    })
    // Typst alone is no choice: the setting is not shown.
    expect(buildRegistry([withChoice, markdown], []).settings).toEqual([])
  })

  it("refuses an option that requires something that is not a plugin id", () => {
    expect(() =>
      plugin("p", {
        settings: [
          {
            key: "p.x",
            type: "choice",
            title: "X",
            default: "a",
            options: [{ value: "a", label: "A", requires: 3 }],
          },
        ],
      }),
    ).toThrow(/requires/)
  })
})
