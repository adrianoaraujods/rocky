import type { Client, WorkspaceSettings } from "@rocky/client"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { BUILT_IN_PLUGINS, type PluginManifest } from "./plugins.ts"
import type { InstalledPlugin } from "./third-party-plugins.ts"
import { WorkspaceSettingsPanel } from "./workspace-settings.tsx"

afterEach(cleanup)

const manifest = (overrides: Record<string, unknown> = {}): PluginManifest => ({
  id: "board",
  name: "Board",
  version: "2.1.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "sandboxed-ui",
  permissions: ["vault:read", "network:api.example.com"],
  contributes: { documentTypes: [] },
  ...overrides,
})

function setup(options: {
  settings?: Partial<WorkspaceSettings>
  installed?: InstalledPlugin[]
  platform?: "desktop" | "web" | "android"
}) {
  let settings: WorkspaceSettings = {
    ignore: [],
    noteNameCollisions: "warn",
    linkTarget: "shortest",
    doubleBracket: false,
    snippets: [],
    enabledPlugins: ["image", "code"],
    allowThirdPartyPlugins: false,
    ...options.settings,
  }
  const saved: WorkspaceSettings[] = []
  const client = {
    readSettings: async () => settings,
    listSnippets: async () => [],
    writeSettings: async (next: WorkspaceSettings) => {
      settings = next
    },
  } as unknown as Client
  const installed = options.installed ?? []
  render(
    <WorkspaceSettingsPanel
      client={client}
      plugins={[
        ...BUILT_IN_PLUGINS,
        ...installed.flatMap((plugin) => plugin.manifest ?? []),
      ]}
      installedPlugins={installed}
      platform={options.platform ?? "web"}
      onSaved={(next) => {
        saved.push(next)
      }}
    />,
  )
  return { saved, user: userEvent.setup() }
}

async function pluginsTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("tab", { name: "Plugins" }))
}

describe("the plugins tab and third-party plugins (ADR-0029)", () => {
  it("starts with third-party plugins not allowed", async () => {
    const { user } = setup({
      installed: [{ folder: "board", manifest: manifest() }],
    })
    await pluginsTab(user)

    const allow = screen.getByRole("switch", {
      name: "Allow third-party plugins",
    })
    expect((allow as HTMLInputElement).checked).toBe(false)
    // Nothing from the vault is listed while they are not allowed.
    expect(screen.queryByText("Board")).toBeNull()
    // The built-in plugins are still listed and switchable.
    expect(screen.getByRole("switch", { name: "Image" })).toBeTruthy()
  })

  it("allows them with a switch saved in the workspace settings", async () => {
    const { user, saved } = setup({})
    await pluginsTab(user)

    await user.click(
      screen.getByRole("switch", { name: "Allow third-party plugins" }),
    )

    expect(saved.at(-1)).toMatchObject({ allowThirdPartyPlugins: true })
  })

  it("lists each plugin of the vault off, with its tier and permissions first", async () => {
    const { user, saved } = setup({
      settings: { allowThirdPartyPlugins: true },
      installed: [{ folder: "board", manifest: manifest() }],
    })
    await pluginsTab(user)

    const row = screen.getByText("Board").closest("li") as HTMLElement
    expect(row.textContent).toContain("Tier: sandboxed-ui")
    expect(row.textContent).toContain("vault:read")
    expect(row.textContent).toContain("network:api.example.com")
    const toggle = within(row).getByRole("switch", { name: "Board" })
    expect((toggle as HTMLInputElement).checked).toBe(false)

    await user.click(toggle)
    expect(saved.at(-1)?.enabledPlugins).toEqual(["image", "code", "board"])
  })

  it("lists a plugin that cannot run here but won't turn it on", async () => {
    const { user } = setup({
      settings: { allowThirdPartyPlugins: true },
      platform: "web",
      installed: [
        {
          folder: "future",
          manifest: manifest({ id: "future", name: "Future", apiVersion: 2 }),
        },
        {
          folder: "desk",
          manifest: manifest({
            id: "desk",
            name: "Desk",
            platforms: ["desktop"],
          }),
        },
        {
          folder: "worker",
          manifest: manifest({
            id: "worker",
            name: "Worker",
            tier: "trusted-worker",
          }),
        },
      ],
    })
    await pluginsTab(user)

    for (const [name, reason] of [
      ["Future", /API version 2/],
      ["Desk", /desktop.*not on web/],
      ["Worker", /trusted-worker/],
    ] as const) {
      const row = screen.getByText(name).closest("li") as HTMLElement
      expect(
        (within(row).getByRole("switch", { name }) as HTMLInputElement)
          .disabled,
        name,
      ).toBe(true)
      expect(row.textContent).toMatch(reason)
    }
  })

  it("lists a plugin whose manifest is invalid, with the problem", async () => {
    const { user } = setup({
      settings: { allowThirdPartyPlugins: true },
      installed: [
        {
          folder: "broken",
          error: ".rocky/plugins/broken/rocky-plugin.json: tier must be one of",
        },
      ],
    })
    await pluginsTab(user)

    const row = screen.getByText("broken").closest("li") as HTMLElement
    expect(row.textContent).toContain("tier must be one of")
    expect(within(row).queryByRole("switch")).toBeNull()
  })

  it("keeps a plugin's id in the enabled list when it is turned off and on", async () => {
    const { user, saved } = setup({
      settings: {
        allowThirdPartyPlugins: true,
        enabledPlugins: ["image", "board"],
      },
      installed: [{ folder: "board", manifest: manifest() }],
    })
    await pluginsTab(user)

    await user.click(screen.getByRole("switch", { name: "Board" }))

    expect(saved.at(-1)?.enabledPlugins).toEqual(["image"])
  })
})
