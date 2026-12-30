import type { WorkspaceSettings } from "@rocky/client"
import { useMemo } from "react"

import {
  pluginAvailability,
  type PluginManifest,
  type PluginPlatform,
  withKeysOf,
} from "./plugins.ts"
import { buildRegistry } from "./registry.ts"
import type { InstalledPlugin } from "./third-party-plugins.ts"

/** The plugins there are in the open vault, and what those that are on add. */
export function usePluginRegistry(
  builtInPlugins: readonly PluginManifest[],
  installed: readonly InstalledPlugin[],
  platform: PluginPlatform,
  settings: WorkspaceSettings | undefined,
) {
  // Every plugin Rocky knows in this vault, listed in the plugins tab; those
  // that can run on this platform are the ones whose contributions count.
  const knownPlugins = useMemo(
    () =>
      [
        ...builtInPlugins,
        ...installed.flatMap((plugin) => plugin.manifest ?? []),
      ].map((plugin) => withKeysOf(plugin, platform)),
    [builtInPlugins, installed, platform],
  )
  const plugins = useMemo(
    () =>
      knownPlugins.filter((plugin) => pluginAvailability(plugin, platform).ok),
    [knownPlugins, platform],
  )
  // What the plugins that are on in this vault contribute: its tools,
  // commands, keybindings and settings (ADR-0029).
  const enabledPlugins = settings?.enabledPlugins
  const shortcuts = settings?.shortcuts
  const sidebarShortcuts = settings?.sidebarShortcuts
  const registry = useMemo(
    () =>
      buildRegistry(plugins, enabledPlugins, { shortcuts, sidebarShortcuts }),
    [plugins, enabledPlugins, shortcuts, sidebarShortcuts],
  )
  return { knownPlugins, plugins, registry }
}
