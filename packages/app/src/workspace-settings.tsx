import type { Client, Snippet, WorkspaceSettings } from "@rocky/client"
import { useEffect, useState } from "react"

import {
  BUILT_IN_PLUGINS,
  CORE_PLUGIN_ID,
  DEFAULT_ENABLED_PLUGINS,
  type PluginManifest,
  type PluginPlatform,
  isPluginShortcut,
  pluginAvailability,
} from "./plugins.ts"
import {
  buildRegistry,
  type RegisteredSetting,
  shortcutLabel,
  sidebarCommandEdges,
} from "./registry.ts"
import type { InstalledPlugin } from "./third-party-plugins.ts"

export type WorkspaceSettingsPanelProps = {
  client: Client
  /** The settings were saved; the tree may have changed with them. */
  onSaved?: (settings: WorkspaceSettings) => void
  /**
   * The plugins to list and whose settings to show: the built-in ones by
   * default, then the valid ones of the vault's `installedPlugins`.
   */
  plugins?: readonly PluginManifest[]
  /**
   * The folders of the vault's `.rocky/plugins/` (ADR-0029), with the problem
   * of each whose manifest is invalid. Empty until the vault allows them.
   */
  installedPlugins?: readonly InstalledPlugin[]
  /** Where Rocky runs, which decides what a plugin can be turned on for. */
  platform?: PluginPlatform
}

/**
 * The open vault's workspace settings (`.rocky/settings.json`). A change is
 * saved as soon as it is made. Each setting is one a plugin contributes
 * (ADR-0029), Rocky's own included. Shown in a dialog, which provides its
 * heading and close button.
 */
export function WorkspaceSettingsPanel({
  client,
  onSaved,
  plugins = BUILT_IN_PLUGINS,
  installedPlugins = [],
  platform = "web",
}: WorkspaceSettingsPanelProps) {
  const [settings, setSettings] = useState<WorkspaceSettings>()
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const [error, setError] = useState<string>()
  const [tab, setTab] = useState<"General" | "Shortcuts" | "Plugins">("General")

  useEffect(() => {
    let current = true
    Promise.all([client.readSettings(), client.listSnippets()]).then(
      ([read, available]) => {
        if (!current) return
        setSettings(read)
        setSnippets(available)
      },
      (cause) =>
        current && setError(`The settings could not be read: ${String(cause)}`),
    )
    return () => {
      current = false
    }
  }, [client])

  async function save(changed: WorkspaceSettings) {
    const previous = settings
    setSettings(changed)
    // The app hears of the change as it is made, not once the write to disk
    // resolves: a keystroke typed straight after the change (typing "[[" the
    // moment the setting is on, say) must not race the persistence. A failed
    // write rolls the change back.
    onSaved?.(changed)
    try {
      await client.writeSettings(changed)
      setError(undefined)
      // Which files are notes follows the enabled plugins and the ignore
      // patterns, so the vault reindexes on the write: the app reads its tree
      // again now that it has.
      if (
        previous &&
        (JSON.stringify(previous.enabledPlugins) !==
          JSON.stringify(changed.enabledPlugins) ||
          JSON.stringify(previous.ignore) !== JSON.stringify(changed.ignore))
      ) {
        onSaved?.(changed)
      }
    } catch (cause) {
      setSettings(previous)
      if (previous) onSaved?.(previous)
      setError(`The settings could not be saved: ${String(cause)}`)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        role="tablist"
        aria-label="Workspace settings"
        className="flex gap-1 border-b"
      >
        {(["General", "Shortcuts", "Plugins"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-sm ${tab === id ? "border-b-2 border-primary font-medium" : "text-muted-foreground"}`}
          >
            {id}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      {settings && tab === "General" && (
        <>
          {buildRegistry(plugins, settings.enabledPlugins).settings.map(
            (setting) => (
              <div key={setting.key}>
                <SettingField
                  setting={setting}
                  settings={settings}
                  onChange={(changed) => void save(changed)}
                />
              </div>
            ),
          )}
          <SnippetToggles
            settings={settings}
            snippets={snippets}
            onChange={(changed) => void save(changed)}
          />
        </>
      )}
      {settings && tab === "Shortcuts" && (
        <SidebarShortcuts
          plugins={plugins}
          settings={settings}
          onChange={(changed) => void save(changed)}
        />
      )}
      {settings && tab === "Plugins" && (
        <PluginToggles
          plugins={plugins}
          installed={installedPlugins}
          platform={platform}
          settings={settings}
          onChange={(changed) => void save(changed)}
        />
      )}
    </div>
  )
}

function SidebarShortcuts({
  plugins,
  settings,
  onChange,
}: {
  plugins: readonly PluginManifest[]
  settings: WorkspaceSettings
  onChange: (settings: WorkspaceSettings) => void
}) {
  const [error, setError] = useState<string>()
  const defaults = buildRegistry(plugins, settings.enabledPlugins).keybindings
  const active = buildRegistry(
    plugins,
    settings.enabledPlugins,
    settings.sidebarShortcuts,
  ).keybindings

  function changeShortcut(command: string, key?: string) {
    if (
      key &&
      [...defaults, ...active].some(
        (binding) =>
          binding.command !== command &&
          binding.key.toLowerCase() === key.toLowerCase(),
      )
    ) {
      setError(`${shortcutLabel(key)} is already assigned.`)
      return
    }
    setError(undefined)
    const sidebarShortcuts = { ...settings.sidebarShortcuts }
    if (key) sidebarShortcuts[command] = key
    else delete sidebarShortcuts[command]
    onChange({ ...settings, sidebarShortcuts })
  }

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">Sidebar shortcuts</legend>
      <p className="text-muted-foreground text-xs" id="sidebar-shortcut-help">
        Focus a shortcut and press Ctrl or Command plus a key. You can also hold
        Shift or Alt.
      </p>
      {defaults
        .filter((binding) => sidebarCommandEdges.has(binding.command))
        .map((binding) => {
          const edge = sidebarCommandEdges.get(binding.command)
          const current = active.find(
            (candidate) => candidate.command === binding.command,
          )
          return (
            <div key={binding.command} className="flex items-center gap-2">
              <label className="flex flex-1 items-center justify-between gap-2 capitalize">
                {`${edge} sidebar`}
                <input
                  readOnly
                  value={shortcutLabel(current?.key ?? binding.key)}
                  aria-describedby="sidebar-shortcut-help"
                  className="border-input w-40 rounded border px-2 py-1 text-sm"
                  onKeyDown={(event) => {
                    if (!(event.ctrlKey || event.metaKey)) return
                    const key = `Mod+${event.shiftKey ? "Shift+" : ""}${event.altKey ? "Alt+" : ""}${event.key.toUpperCase()}`
                    if (!isPluginShortcut(key)) return
                    event.stopPropagation()
                    event.preventDefault()
                    if (!event.repeat) changeShortcut(binding.command, key)
                  }}
                />
              </label>
              <button
                type="button"
                className="text-sm underline disabled:opacity-50"
                aria-label={`Reset ${edge} sidebar shortcut`}
                disabled={!settings.sidebarShortcuts?.[binding.command]}
                onClick={() => changeShortcut(binding.command)}
              >
                Reset
              </button>
            </div>
          )
        })}
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </fieldset>
  )
}

/**
 * The plugins of the vault, switched per vault, each with its tier and the
 * access it asks for shown before it is turned on (ADR-0029). Rocky's own
 * come first; the vault's third-party plugins follow once the vault allows
 * them, as Obsidian's restricted mode does, and each starts off.
 */
function PluginToggles({
  plugins,
  installed,
  platform,
  settings,
  onChange,
}: {
  plugins: readonly PluginManifest[]
  installed: readonly InstalledPlugin[]
  platform: PluginPlatform
  settings: WorkspaceSettings
  onChange: (settings: WorkspaceSettings) => void
}) {
  const enabled = settings.enabledPlugins ?? [...DEFAULT_ENABLED_PLUGINS]
  const allowed = settings.allowThirdPartyPlugins === true
  const thirdParty = new Set(installed.map((plugin) => plugin.folder))
  const row = (plugin: PluginManifest) => (
    <PluginRow
      key={plugin.id}
      plugin={plugin}
      platform={platform}
      on={enabled.includes(plugin.id)}
      onToggle={(on) =>
        onChange({
          ...settings,
          enabledPlugins: on
            ? [...enabled, plugin.id]
            : enabled.filter((id) => id !== plugin.id),
        })
      }
    />
  )
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-3">
        {plugins
          .filter(
            (plugin) =>
              plugin.id !== CORE_PLUGIN_ID && !thirdParty.has(plugin.id),
          )
          .map(row)}
      </ul>
      <fieldset className="flex flex-col gap-3 border-t pt-3">
        <legend className="text-muted-foreground pb-1 text-xs">
          Third-party plugins
        </legend>
        <label className="flex items-start justify-between gap-4">
          <span className="flex flex-col gap-1">
            <span className="font-medium">Allow third-party plugins</span>
            <span className="text-muted-foreground text-xs">
              Plugins in this vault's .rocky/plugins/ can add tools and run code
              in a frame. Turn this on only for a vault you trust; each plugin
              then starts off.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Allow third-party plugins"
            checked={allowed}
            aria-checked={allowed}
            onChange={(event) =>
              onChange({
                ...settings,
                allowThirdPartyPlugins: event.target.checked,
              })
            }
          />
        </label>
        {allowed &&
          (installed.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              No plugins found. Copy a plugin's folder into .rocky/plugins/ in
              this vault.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {installed.map((plugin) =>
                plugin.manifest ? (
                  row(plugin.manifest)
                ) : (
                  <li key={plugin.folder} className="flex flex-col gap-1">
                    <span className="font-medium">{plugin.folder}</span>
                    <span className="text-destructive text-xs">
                      {plugin.error}
                    </span>
                  </li>
                ),
              )}
            </ul>
          ))}
      </fieldset>
    </div>
  )
}

/** One plugin: what it is, what it may do, and a switch unless it can't run. */
function PluginRow({
  plugin,
  platform,
  on,
  onToggle,
}: {
  plugin: PluginManifest
  platform: PluginPlatform
  on: boolean
  onToggle: (on: boolean) => void
}) {
  const availability = pluginAvailability(plugin, platform)
  return (
    <li className="flex items-start justify-between gap-4">
      <div className="flex flex-col gap-1">
        <span className="font-medium">{plugin.name}</span>
        <span className="text-muted-foreground text-xs">
          Tier: {plugin.tier} · Permissions:{" "}
          {plugin.permissions.join(", ") || "none"}
        </span>
        {!availability.ok && (
          <span className="text-destructive text-xs">
            {availability.reason}
          </span>
        )}
      </div>
      <input
        type="checkbox"
        role="switch"
        aria-label={plugin.name}
        aria-checked={on}
        checked={on}
        disabled={!availability.ok}
        onChange={(event) => onToggle(event.target.checked)}
      />
    </li>
  )
}

/** One setting a plugin contributes, read from and written to `settings.json`. */
function SettingField({
  setting,
  settings,
  onChange,
}: {
  setting: RegisteredSetting
  settings: WorkspaceSettings
  onChange: (settings: WorkspaceSettings) => void
}) {
  const stored = settings[setting.key]
  if (setting.type === "boolean") {
    return (
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={typeof stored === "boolean" ? stored : setting.default}
          onChange={(event) =>
            onChange({ ...settings, [setting.key]: event.target.checked })
          }
        />
        {setting.title}
      </label>
    )
  }
  return (
    <Choice
      legend={setting.title}
      value={typeof stored === "string" ? stored : setting.default}
      options={setting.options}
      onChange={(value) => onChange({ ...settings, [setting.key]: value })}
    />
  )
}

/** The vault's CSS files, each switched on or off in workspace settings. */
function SnippetToggles({
  settings,
  snippets,
  onChange,
}: {
  settings: WorkspaceSettings
  snippets: Snippet[]
  onChange: (settings: WorkspaceSettings) => void
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-muted-foreground pb-1 text-xs">
        CSS snippets
      </legend>
      {snippets.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          Add CSS files to .rocky/snippets/ to style this vault.
        </p>
      ) : (
        snippets.map((snippet) => (
          <label key={snippet.name} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.snippets.includes(snippet.name)}
              onChange={(event) =>
                onChange({
                  ...settings,
                  snippets: event.target.checked
                    ? [...settings.snippets, snippet.name]
                    : settings.snippets.filter((name) => name !== snippet.name),
                })
              }
            />
            {snippet.name}
          </label>
        ))
      )}
    </fieldset>
  )
}

function Choice<T extends string>({
  legend,
  value,
  options,
  onChange,
}: {
  legend: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-muted-foreground pb-1 text-xs">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="flex items-center gap-2">
          <input
            type="radio"
            name={legend}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  )
}
