import type { SidebarEdge } from "./layout.ts"

import {
  CORE_PLUGIN_ID,
  PLUGIN_API_VERSION,
  type PluginCommand,
  type PluginKeybinding,
  type PluginManifest,
  type PluginSetting,
  type PluginTool,
  pluginEnabled,
} from "./plugins.ts"
import {
  isShortcut,
  ownShortcuts,
  sameShortcut,
  shortcutLabel,
  type ShortcutScope,
  type ShortcutSettings,
} from "./shortcut-keys.ts"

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
  scope: ShortcutScope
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
  "new-from-template",
  "insert-template",
  "copy-file",
  "insert-formula",
  "toggle-source",
  "reveal-file",
  "add-property",
  "split-right",
  "split-down",
  "new-tab",
])

/**
 * Registers the contributions of the plugins that are on in a vault whose
 * `enabledPlugins` setting is `enabledPlugins`. The core plugin is always on;
 * a plugin that targets another plugin API version, or the unbuilt
 * `trusted-worker` tier, contributes nothing. When
 * two contributions clash (same tool id, command id, setting key or key
 * combination) the first registered wins, so Rocky's own are never shadowed.
 * `own` has the shortcuts the user chose, which win over all others.
 */
export function buildRegistry(
  plugins: readonly PluginManifest[],
  enabledPlugins: readonly string[] | undefined,
  own?: ShortcutSettings,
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
  const rawKeybindings: PluginKeybinding[] = []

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
    rawKeybindings.push(...(contributes.keybindings ?? []))
  }

  const keybindings = resolveKeys(commands, rawKeybindings, own)
  for (const command of commands) {
    // A command shows its first key combination.
    const first = keybindings.find((key) => key.command === command.id)
    if (first) command.shortcut = shortcutLabel(first.key)
  }
  return { tools, commands, keybindings, settings }
}

/**
 * The keys of `commands`: the user's own come before all that plugins
 * contribute, and take the place of every one of the command's.
 */
function resolveKeys(
  commands: readonly RegisteredCommand[],
  contributed: readonly PluginKeybinding[],
  settings: ShortcutSettings | undefined,
): RegisteredKeybinding[] {
  const own = ownShortcuts(settings)
  const chosen: RegisteredKeybinding[] = []
  const settled = new Set<string>()
  const isTaken = (key: string) =>
    chosen.some((binding) => sameShortcut(binding.key, key))
  const add = (command: RegisteredCommand, binding: PluginKeybinding) => {
    if (isTaken(binding.key)) return false
    chosen.push({
      ...binding,
      pluginId: command.pluginId,
      runs: command.runs,
      scope: binding.scope ?? "app",
    })
    return true
  }
  for (const command of commands) {
    const key = own.get(command.id)
    const scope = scopeOf(command.id, contributed)
    if (key === null) settled.add(command.id)
    // One that is no shortcut, or another command's too, does not count.
    else if (
      isShortcut(key, scope) &&
      add(command, { command: command.id, key, scope })
    )
      settled.add(command.id)
  }
  for (const binding of contributed) {
    const command = commands.find(({ id }) => id === binding.command)
    if (command && !settled.has(command.id)) add(command, binding)
  }
  return chosen
}

/** Where the shortcut of a command is heard, also when it has none. */
export function scopeOf(
  command: string,
  contributed: readonly PluginKeybinding[],
): ShortcutScope {
  return (
    contributed.find((binding) => binding.command === command)?.scope ?? "app"
  )
}
