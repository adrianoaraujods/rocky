import { describe, expect, it } from "vitest"

import {
  BUILT_IN_PLUGINS,
  DEFAULT_ENABLED_PLUGINS,
  documentTypeAt,
  parsePluginManifest,
  pluginAvailability,
  pluginEnabled,
  validatePluginManifest,
  type PluginPlatform,
  withKeysOf,
} from "./plugins.ts"
import imageManifest from "./plugins/image/rocky-plugin.json"

/** What validation leaves of a document type's `create`. */
const validatedCreate = (create: unknown) =>
  validatePluginManifest({
    id: "demo",
    name: "Demo",
    version: "1.0.0",
    apiVersion: 1,
    platforms: ["web"],
    tier: "declarative",
    permissions: [],
    contributes: {
      documentTypes: [
        {
          id: "demo",
          name: "Demo",
          extensions: [".demo"],
          note: false,
          view: "code",
          create,
        },
      ],
    },
  }).contributes.documentTypes[0]?.create

describe("plugin manifests (ADR-0029)", () => {
  it("loads the built-in Image manifest through the shared contract", () => {
    expect(BUILT_IN_PLUGINS.map((plugin) => plugin.id)).toEqual([
      "core",
      "image",
      "code",
      "pdf",
      "markdown",
      "excalidraw",
      "spreadsheet",
      "templates",
      "template-scripts",
      "terminal",
      "web-page",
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

  it("loads the built-in PDF manifest: PDF files, never notes, read-only", () => {
    const pdf = BUILT_IN_PLUGINS.find((plugin) => plugin.id === "pdf")
    expect(pdf?.tier).toBe("declarative")
    expect(pdf?.permissions).toEqual(["vault:read"])
    expect(pdf?.platforms).toEqual(["desktop", "web", "android"])
    for (const path of ["report.pdf", "Papers/Attention.PDF"]) {
      expect(documentTypeAt(BUILT_IN_PLUGINS, path)).toMatchObject({
        id: "pdf",
        pluginId: "pdf",
        note: false,
        view: "pdf",
      })
    }
    expect(documentTypeAt(BUILT_IN_PLUGINS, ".pdf")).toBeUndefined()
    expect(pluginEnabled(undefined, "pdf")).toBe(true)
    expect(pluginEnabled(["image", "code"], "pdf")).toBe(false)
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

  it("reads what a new file of a type holds", () => {
    expect(validatedCreate({ text: "", icon: "sheet" })).toEqual({
      text: "",
      icon: "sheet",
    })
    expect(validatedCreate(undefined)).toBeUndefined()
    expect(() => validatedCreate({})).toThrow(/create\.text must be a string/)
    expect(() => validatedCreate({ text: "", html: "" })).toThrow(
      /html is not a known/,
    )
  })

  describe("contributions", () => {
    const base = {
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      apiVersion: 1,
      platforms: ["desktop", "web", "android"],
      tier: "declarative",
      permissions: [],
    }
    const manifest = (contributes: Record<string, unknown>) => ({
      ...base,
      contributes: { documentTypes: [], ...contributes },
    })

    it("reads tools with a default edge and the built-in view they reuse", () => {
      const parsed = validatePluginManifest(
        manifest({
          tools: [
            {
              id: "outline",
              name: "Outline",
              icon: "heading",
              defaultEdge: "right",
              view: "toc",
              extra: { title: "New outline" },
            },
          ],
        }),
      )
      expect(parsed.contributes.tools).toEqual([
        {
          id: "outline",
          name: "Outline",
          icon: "heading",
          defaultEdge: "right",
          view: "toc",
          extra: { title: "New outline" },
        },
      ])
    })

    it("rejects a tool without a valid default edge, id or view", () => {
      const tool = { id: "outline", name: "Outline", defaultEdge: "left" }
      expect(() =>
        validatePluginManifest(manifest({ tools: [{ ...tool, view: "toc" }] })),
      ).not.toThrow()
      expect(() =>
        validatePluginManifest(
          manifest({
            tools: [{ ...tool, defaultEdge: "middle", view: "toc" }],
          }),
        ),
      ).toThrow(/contributes\.tools\[0\]\.defaultEdge must be one of/)
      expect(() =>
        validatePluginManifest(manifest({ tools: [{ ...tool }] })),
      ).toThrow(/contributes\.tools\[0\]\.view must be a non-empty string/)
      expect(() =>
        validatePluginManifest(
          manifest({ tools: [{ ...tool, id: "Outline", view: "toc" }] }),
        ),
      ).toThrow(/contributes\.tools\[0\]\.id must be a lower-case/)
      expect(() =>
        validatePluginManifest(
          manifest({ tools: [{ ...tool, view: "toc", color: "red" }] }),
        ),
      ).toThrow(/color is not a known field/)
    })

    it("reads commands, keybindings and settings", () => {
      const parsed = validatePluginManifest(
        manifest({
          commands: [
            {
              id: "demo.go",
              title: "Go",
              keywords: ["jump"],
              runs: "quick-open",
            },
          ],
          keybindings: [
            { command: "demo.go", key: "Mod+Shift+G" },
            { command: "demo.go", key: "Mod+J", scope: "editor" },
          ],
          settings: [
            {
              key: "demo.flag",
              type: "boolean",
              title: "Flag",
              default: true,
            },
            {
              key: "demo.mode",
              type: "choice",
              title: "Mode",
              default: "a",
              options: [
                { value: "a", label: "A" },
                { value: "b", label: "B" },
              ],
            },
            {
              key: "demo.place",
              type: "text",
              title: "Place",
              default: "Here",
            },
          ],
        }),
      )
      expect(parsed.contributes.commands).toEqual([
        { id: "demo.go", title: "Go", keywords: ["jump"], runs: "quick-open" },
      ])
      expect(parsed.contributes.keybindings).toHaveLength(2)
      expect(parsed.contributes.settings).toHaveLength(3)
    })

    it("gives each platform only the keys that count there", () => {
      const parsed = validatePluginManifest(
        manifest({
          keybindings: [
            { command: "demo.go", key: "Mod+G" },
            { command: "demo.go", key: "Mod+J", platforms: ["desktop"] },
          ],
        }),
      )
      const keysOn = (platform: PluginPlatform) =>
        withKeysOf(parsed, platform).contributes.keybindings?.map(
          ({ key }) => key,
        )
      expect(keysOn("desktop")).toEqual(["Mod+G", "Mod+J"])
      expect(keysOn("web")).toEqual(["Mod+G"])
      for (const platforms of [[], ["mac"]])
        expect(() =>
          validatePluginManifest(
            manifest({
              keybindings: [{ command: "demo.go", key: "Mod+J", platforms }],
            }),
          ),
        ).toThrow(/contributes\.keybindings\[0\]\.platforms/)
    })

    it("rejects malformed commands, keybindings and settings", () => {
      expect(() =>
        validatePluginManifest(manifest({ commands: [{ id: "demo.go" }] })),
      ).toThrow(/contributes\.commands\[0\]\.title must be a non-empty/)
      expect(() =>
        validatePluginManifest(
          manifest({ keybindings: [{ command: "demo.go", key: "Ctrl+" }] }),
        ),
      ).toThrow(/contributes\.keybindings\[0\]\.key must look like/)
      expect(() =>
        validatePluginManifest(
          manifest({
            settings: [
              { key: "demo.x", type: "number", title: "X", default: 1 },
            ],
          }),
        ),
      ).toThrow(/contributes\.settings\[0\]\.type must be one of/)
      expect(() =>
        validatePluginManifest(
          manifest({
            settings: [
              { key: "demo.x", type: "boolean", title: "X", default: "yes" },
            ],
          }),
        ),
      ).toThrow(/contributes\.settings\[0\]\.default must be a boolean/)
      expect(() =>
        validatePluginManifest(
          manifest({
            settings: [
              {
                key: "other.x",
                type: "boolean",
                title: "X",
                default: true,
              },
            ],
          }),
        ),
      ).toThrow(/contributes\.settings\[0\]\.key must start with "demo\."/)
    })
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

describe("the web page plugin's manifest (issue #101)", () => {
  const manifest = BUILT_IN_PLUGINS.find((plugin) => plugin.id === "web-page")

  it("runs on the desktop only, and is off by default", () => {
    expect(manifest?.platforms).toEqual(["desktop"])
    expect(pluginAvailability(manifest!, "desktop")).toEqual({ ok: true })
    expect(pluginAvailability(manifest!, "web").ok).toBe(false)
    expect(pluginAvailability(manifest!, "android").ok).toBe(false)
    expect(DEFAULT_ENABLED_PLUGINS).not.toContain("web-page")
  })

  it("declares the permissions and commands for opening and saving pages", () => {
    expect(manifest?.tier).toBe("declarative")
    expect(manifest?.permissions).toEqual([
      "vault:read",
      "open-external",
      "vault:write",
    ])
    expect(manifest?.contributes.tools).toContainEqual({
      id: "bookmarks",
      name: "Bookmarks",
      icon: "bookmark",
      defaultEdge: "left",
      view: "bookmarks",
    })
    expect(manifest?.contributes.documentTypes).toEqual([])
    expect(manifest?.contributes.commands?.map((c) => c.runs)).toEqual([
      "open-web-page",
      "save-web-page-shortcut",
    ])
  })
})
