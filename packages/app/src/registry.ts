import type { SidebarEdge } from "./layout.ts"

import {
  CORE_PLUGIN_ID,
  PLUGIN_API_VERSION,
  type PluginCommand,
  type PluginKeybinding,
  type PluginManifest,
  type PluginSetting,
  type PluginTool,
  isPluginShortcut,
  pluginEnabled,
} from "./plugins.ts"

export type RegisteredTool = PluginTool & { pluginId: string }

export type RegisteredCommand = PluginCommand & {
  pluginId: string
  /** The built-in command to run; see `PluginCommand.runs`. */
  runs: string
  /** The command's key combination for display, such as `Ctrl+O`. */
  shortcut?: string
}

export type RegisteredKeybinding = PluginKeybinding & {
  pluginId: string
  runs: string
  scope: "app" | "editor"
}

export type RegisteredSetting = PluginSetting & { pluginId: string }

/**
 * What the enabled plugins contribute (ADR-0029). Rebuilt whenever the
 * vault's enabled plugins change; everything that used to be a hard-coded
 * list (tools, palette commands, keybindings, settings) reads from here.
 */
export interface PluginRegistry {
  tools: RegisteredTool[]
  commands: RegisteredCommand[]
  keybindings: RegisteredKeybinding[]
  settings: RegisteredSetting[]
}

export const sidebarCommandEdges: ReadonlyMap<string, SidebarEdge> = new Map([
  ["toggle-sidebar", "left"],
  ["toggle-right-sidebar", "right"],
  ["toggle-top-sidebar", "top"],
  ["toggle-bottom-sidebar", "bottom"],
])

/** The commands whose keys the Shortcuts tab changes, as it names them. */
export const changeableShortcuts: ReadonlyMap<string, string> = new Map([
  ["toggle-sidebar", "Left sidebar"],
  ["toggle-right-sidebar", "Right sidebar"],
  ["toggle-top-sidebar", "Top sidebar"],
  ["toggle-bottom-sidebar", "Bottom sidebar"],
  ["toggle-hidden-files", "Hidden files"],
])

/**
 * Commands that put the focus in a field, such as a name in the file tree, in
 * the note's text or in a New tab: the palette leaves it there as it closes.
 */
export const FIELD_COMMANDS = new Set([
  "new-note",
  "new-typst-note",
  "new-markdown-note",
  "new-folder",
  "new-drawing",
  "new-spreadsheet",
  "insert-formula",
  "toggle-source",
  "new-tab",
])

/** `Mod+Shift+g` as shown to the user: `Ctrl+Shift+G`. */
export function shortcutLabel(key: string): string {
  return key
    .split("+")
    .map((part) => (part === "Mod" ? "Ctrl" : part.toUpperCase()))
    .map((part) => (part === "SHIFT" ? "Shift" : part === "ALT" ? "Alt" : part))
    .join("+")
}

/**
 * Registers the contributions of the plugins that are on in a vault whose
 * `enabledPlugins` setting is `enabledPlugins`. The core plugin is always on;
 * a plugin that targets another plugin API version, or the unbuilt
 * `trusted-worker` tier, contributes nothing. When
 * two contributions clash (same tool id, command id, setting key or key
 * combination) the first registered wins, so Rocky's own are never shadowed.
 */
export function buildRegistry(
  plugins: readonly PluginManifest[],
  enabledPlugins: readonly string[] | undefined,
  sidebarShortcuts?: Record<string, string>,
): PluginRegistry {
  const active = plugins.filter(
    (plugin) =>
      plugin.apiVersion === PLUGIN_API_VERSION &&
      plugin.tier !== "trusted-worker" &&
      (plugin.id === CORE_PLUGIN_ID ||
        pluginEnabled(enabledPlugins, plugin.id)),
  )
  const tools: RegisteredTool[] = []
  const commands: RegisteredCommand[] = []
  const settings: RegisteredSetting[] = []
  const rawKeybindings: { pluginId: string; binding: PluginKeybinding }[] = []

  const addCommand = (command: RegisteredCommand) => {
    if (!commands.some((existing) => existing.id === command.id)) {
      commands.push(command)
    }
  }

  for (const plugin of active) {
    const { contributes } = plugin
    for (const command of contributes.commands ?? []) {
      addCommand({
        ...command,
        pluginId: plugin.id,
        runs: command.runs ?? command.id,
      })
    }
    for (const tool of contributes.tools ?? []) {
      if (tools.some((existing) => existing.id === tool.id)) continue
      tools.push({ ...tool, pluginId: plugin.id })
      addCommand({
        id: `show-tool:${tool.id}`,
        title: `Show ${tool.name}`,
        pluginId: plugin.id,
        runs: `show-tool:${tool.id}`,
      })
      if (tool.extra) {
        addCommand({
          id: `new-tool-instance:${tool.id}`,
          title: tool.extra.title,
          keywords: ["extra", "instance"],
          pluginId: plugin.id,
          runs: `new-tool-instance:${tool.id}`,
        })
      }
    }
    for (const setting of contributes.settings ?? []) {
      if (settings.some((existing) => existing.key === setting.key)) continue
      if (setting.type === "choice") {
        // An option can need another plugin; a choice left with one option
        // is no choice, and is not shown.
        const options = setting.options.filter(
          (option) =>
            !option.requires ||
            active.some((candidate) => candidate.id === option.requires),
        )
        if (options.length < 2 && options.length < setting.options.length) {
          continue
        }
        settings.push({ ...setting, options, pluginId: plugin.id })
        continue
      }
      settings.push({ ...setting, pluginId: plugin.id })
    }
    for (const binding of contributes.keybindings ?? []) {
      rawKeybindings.push({ pluginId: plugin.id, binding })
    }
  }

  const keybindings: RegisteredKeybinding[] = []
  for (const { pluginId, binding } of rawKeybindings) {
    const command = commands.find(
      (candidate) => candidate.id === binding.command,
    )
    if (!command) continue
    const override = sidebarShortcuts?.[command.id]
    const key =
      pluginId === CORE_PLUGIN_ID &&
      changeableShortcuts.has(command.id) &&
      isPluginShortcut(override) &&
      !rawKeybindings.some(
        ({ binding: other }) =>
          other.command !== command.id &&
          other.key.toLowerCase() === override.toLowerCase(),
      ) &&
      !keybindings.some(
        (other) => other.key.toLowerCase() === override.toLowerCase(),
      )
        ? override
        : binding.key
    if (
      keybindings.some(
        (existing) => existing.key.toLowerCase() === key.toLowerCase(),
      )
    ) {
      continue
    }
    keybindings.push({
      ...binding,
      key,
      pluginId,
      runs: command.runs,
      scope: binding.scope ?? "app",
    })
    // A command shows its first key combination.
    command.shortcut ??= shortcutLabel(key)
  }
  return { tools, commands, keybindings, settings }
}
