import type { Client, Snippet, WorkspaceSettings } from "@rocky/client"
import { useEffect, useState } from "react"

import {
  BUILT_IN_PLUGINS,
  CORE_PLUGIN_ID,
  DEFAULT_ENABLED_PLUGINS,
  PLUGIN_API_VERSION,
  type PluginManifest,
} from "./plugins.ts"
import { buildRegistry, type RegisteredSetting } from "./registry.ts"

export type WorkspaceSettingsPanelProps = {
  client: Client
  /** The settings were saved; the tree may have changed with them. */
  onSaved?: (settings: WorkspaceSettings) => void
  /** The plugins to list and whose settings to show; the built-in ones by default. */
  plugins?: readonly PluginManifest[]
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
}: WorkspaceSettingsPanelProps) {
  const [settings, setSettings] = useState<WorkspaceSettings>()
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const [error, setError] = useState<string>()
  const [tab, setTab] = useState<"general" | "plugins">("general")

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
        {(["general", "plugins"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-sm ${tab === id ? "border-b-2 border-primary font-medium" : "text-muted-foreground"}`}
          >
            {id === "general" ? "General" : "Plugins"}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      {settings && tab === "general" && (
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
      {settings && tab === "plugins" && (
        <PluginToggles
          plugins={plugins}
          settings={settings}
          onChange={(changed) => void save(changed)}
        />
      )}
    </div>
  )
}

/** Built-in plugins and the access each asks for, switched per vault. */
function PluginToggles({
  plugins,
  settings,
  onChange,
}: {
  plugins: readonly PluginManifest[]
  settings: WorkspaceSettings
  onChange: (settings: WorkspaceSettings) => void
}) {
  const enabled = settings.enabledPlugins ?? [...DEFAULT_ENABLED_PLUGINS]
  return (
    <ul className="flex flex-col gap-3">
      {plugins
        .filter((plugin) => plugin.id !== CORE_PLUGIN_ID)
        .map((plugin) => {
          const on = enabled.includes(plugin.id)
          const compatible = plugin.apiVersion === PLUGIN_API_VERSION
          return (
            <li
              key={plugin.id}
              className="flex items-start justify-between gap-4"
            >
              <div className="flex flex-col gap-1">
                <span className="font-medium">{plugin.name}</span>
                <span className="text-muted-foreground text-xs">
                  Tier: {plugin.tier} · Permissions:{" "}
                  {plugin.permissions.join(", ") || "none"}
                </span>
                {!compatible && (
                  <span className="text-destructive text-xs">
                    This plugin needs a different Rocky plugin API version.
                  </span>
                )}
              </div>
              <input
                type="checkbox"
                role="switch"
                aria-label={plugin.name}
                aria-checked={on}
                checked={on}
                disabled={!compatible}
                onChange={(event) =>
                  onChange({
                    ...settings,
                    enabledPlugins: event.target.checked
                      ? [...enabled, plugin.id]
                      : enabled.filter((id) => id !== plugin.id),
                  })
                }
              />
            </li>
          )
        })}
    </ul>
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
