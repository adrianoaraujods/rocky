import type {
  Client,
  Snippet,
  WindowFrame,
  WorkspaceSettings,
} from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import { Switch } from "@rocky/ui/components/switch"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@rocky/ui/components/tabs"
import { type ReactNode, useEffect, useId, useState } from "react"

import {
  BUILT_IN_PLUGINS,
  CORE_PLUGIN_ID,
  DEFAULT_ENABLED_PLUGINS,
  type PluginManifest,
  type PluginPlatform,
  type PluginTier,
  isPluginShortcut,
  pluginAvailability,
} from "./plugins.ts"
import {
  buildRegistry,
  changeableShortcuts,
  type RegisteredSetting,
  shortcutLabel,
} from "./registry.ts"
import type { InstalledPlugin } from "./third-party-plugins.ts"
import type { AppWindow } from "./window-frame.tsx"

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
  /** The app's window, where the user can choose its frame (ADR-0033). */
  appWindow?: AppWindow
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
  appWindow,
}: WorkspaceSettingsPanelProps) {
  const [settings, setSettings] = useState<WorkspaceSettings>()
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const [error, setError] = useState<string>()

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
      // again now that it has, and searches again.
      if (
        previous &&
        (JSON.stringify(previous.enabledPlugins) !==
          JSON.stringify(changed.enabledPlugins) ||
          JSON.stringify(previous.ignore) !== JSON.stringify(changed.ignore) ||
          previous.includeHiddenInSearch !== changed.includeHiddenInSearch)
      ) {
        onSaved?.(changed)
      }
    } catch (cause) {
      setSettings(previous)
      if (previous) onSaved?.(previous)
      setError(`The settings could not be saved: ${String(cause)}`)
    }
  }

  const change = (changed: WorkspaceSettings) => void save(changed)
  return (
    <Tabs defaultValue="General" className="flex flex-col gap-4 text-sm">
      {/* Stays in place while the tab's content scrolls under it. */}
      <div className="bg-popover sticky -top-1 z-10 flex flex-col gap-2">
        <TabsList aria-label="Workspace settings">
          <TabsTab value="General">General</TabsTab>
          {appWindow && <TabsTab value="Appearance">Appearance</TabsTab>}
          <TabsTab value="Shortcuts">Shortcuts</TabsTab>
          <TabsTab value="Plugins">Plugins</TabsTab>
        </TabsList>
        {error && (
          <p role="alert" className="text-destructive pb-1 text-xs">
            {error}
          </p>
        )}
      </div>
      {settings && (
        <>
          <TabsPanel value="General" className="flex flex-col gap-5">
            {buildRegistry(plugins, settings.enabledPlugins).settings.map(
              (setting) => (
                <SettingField
                  key={setting.key}
                  setting={setting}
                  settings={settings}
                  onChange={change}
                />
              ),
            )}
            <SnippetToggles
              settings={settings}
              snippets={snippets}
              onChange={change}
            />
          </TabsPanel>
          {appWindow && (
            <TabsPanel value="Appearance">
              <WindowFrameSetting {...appWindow} />
            </TabsPanel>
          )}
          <TabsPanel value="Shortcuts">
            <Shortcuts
              plugins={plugins}
              settings={settings}
              onChange={change}
            />
          </TabsPanel>
          <TabsPanel value="Plugins">
            <PluginToggles
              plugins={plugins}
              installed={installedPlugins}
              platform={platform}
              settings={settings}
              onChange={change}
            />
          </TabsPanel>
        </>
      )}
    </Tabs>
  )
}

/**
 * What the settings Rocky ships mean. The manifest has no field for it, so a
 * third-party plugin's settings show their title only.
 */
const SETTING_HELP: Record<string, string> = {
  defaultNoteType:
    "What New note creates. Notes you already have stay as they are.",
  noteNameCollisions:
    "Links find notes by name, so two notes with one name can be hard to tell apart.",
  linkTarget:
    "How Rocky writes a link it inserts. Shortest is the note's name, or a longer path when notes share it.",
  doubleBracket:
    "When off, the brackets are ordinary text. In properties they always open it.",
  includeHiddenInSearch:
    "Search, quick open and the link picker also find files and folders whose name starts with a dot. The file tree has its own button for them.",
  "pdf.indexText":
    "Search also finds words inside this vault's PDFs. Reading them takes a while the first time.",
}

/** A titled group of controls, with a line of help under its title. */
function Section({
  title,
  help,
  children,
}: {
  title: string
  help?: string
  children: ReactNode
}) {
  const helpId = useId()
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-1"
      aria-describedby={help && helpId}
    >
      <legend className="font-medium">{title}</legend>
      {help && (
        <p id={helpId} className="text-muted-foreground pb-1 text-xs">
          {help}
        </p>
      )}
      {children}
    </fieldset>
  )
}

function Shortcuts({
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
  const { keybindings: active, commands } = buildRegistry(
    plugins,
    settings.enabledPlugins,
    settings.sidebarShortcuts,
  )

  function changeShortcut(command: string, key?: string) {
    const taken =
      key &&
      [...active, ...defaults].find(
        (binding) =>
          binding.command !== command &&
          binding.key.toLowerCase() === key.toLowerCase(),
      )
    if (taken) {
      const title = commands.find(({ id }) => id === taken.command)?.title
      setError(
        `${shortcutLabel(key)} is already assigned${title ? ` to ${title}` : ""}.`,
      )
      return
    }
    setError(undefined)
    const sidebarShortcuts = { ...settings.sidebarShortcuts }
    if (key) sidebarShortcuts[command] = key
    else delete sidebarShortcuts[command]
    onChange({ ...settings, sidebarShortcuts })
  }

  return (
    <Section
      title="Shortcuts"
      help="Focus a shortcut and press Ctrl or Command plus a key. You can also hold Shift or Alt."
    >
      {defaults
        .filter((binding) => changeableShortcuts.has(binding.command))
        .map((binding) => {
          const label = changeableShortcuts.get(binding.command) ?? ""
          const current = active.find(
            (candidate) => candidate.command === binding.command,
          )
          return (
            <div key={binding.command} className="flex items-center gap-2">
              <label className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2">
                {label}
                <Input
                  readOnly
                  value={shortcutLabel(current?.key ?? binding.key)}
                  className="w-44"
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
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Reset ${label.toLowerCase()} shortcut`}
                disabled={!settings.sidebarShortcuts?.[binding.command]}
                onClick={() => changeShortcut(binding.command)}
              >
                Reset
              </Button>
            </div>
          )
        })}
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </Section>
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
      builtIn={!thirdParty.has(plugin.id)}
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
    <div className="flex flex-col gap-6">
      <Section
        title="Built-in plugins"
        help="These ship with Rocky. Turn on what this vault needs."
      >
        <ul className="divide-y">
          {plugins
            .filter(
              (plugin) =>
                plugin.id !== CORE_PLUGIN_ID && !thirdParty.has(plugin.id),
            )
            .map(row)}
        </ul>
      </Section>
      <Section
        title="Third-party plugins"
        help="These live in this vault's .rocky/plugins/ and can run code in an isolated frame. Allow them only in a vault you trust."
      >
        <label
          htmlFor="allow-third-party"
          className="flex cursor-pointer items-center justify-between gap-4 py-2"
        >
          Allow third-party plugins
          <Switch
            id="allow-third-party"
            checked={allowed}
            onCheckedChange={(allowThirdPartyPlugins) =>
              onChange({ ...settings, allowThirdPartyPlugins })
            }
          />
        </label>
        {!allowed ? (
          <p className="text-muted-foreground text-xs">
            Allowing them turns none on: each starts off, listed here with what
            it may do.
          </p>
        ) : installed.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No plugins found. Copy a plugin's folder into .rocky/plugins/ in
            this vault.
          </p>
        ) : (
          <ul className="divide-y border-t">
            {installed.map((plugin) =>
              plugin.manifest ? (
                row(plugin.manifest)
              ) : (
                <li key={plugin.folder} className="flex flex-col gap-1 py-3">
                  <span className="font-medium">{plugin.folder}</span>
                  <span className="text-destructive text-xs break-words">
                    {plugin.error}
                  </span>
                </li>
              ),
            )}
          </ul>
        )}
      </Section>
    </div>
  )
}

/** One plugin: what it adds, what it may do, and a switch unless it can't run. */
function PluginRow({
  plugin,
  builtIn,
  platform,
  on,
  onToggle,
}: {
  plugin: PluginManifest
  builtIn: boolean
  platform: PluginPlatform
  on: boolean
  onToggle: (on: boolean) => void
}) {
  const detailsId = useId()
  const availability = pluginAvailability(plugin, platform)
  const adds = contributionsOf(plugin)
  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <div id={detailsId} className="flex min-w-0 flex-col gap-1 text-xs">
        <span className="text-sm font-medium">{plugin.name}</span>
        {!availability.ok && <span>{availability.reason}</span>}
        {adds && <span className="text-muted-foreground">{adds}</span>}
        <span>
          {accessOf(plugin.permissions)}
          {!builtIn && ` ${TIER_TEXT[plugin.tier]}`}
        </span>
        <span className="text-muted-foreground break-words">
          Tier: {plugin.tier} · Permissions:{" "}
          {plugin.permissions.join(", ") || "none"}
        </span>
      </div>
      <label className="text-muted-foreground flex shrink-0 cursor-pointer items-center gap-2 text-xs has-disabled:cursor-default">
        {!availability.ok ? "Unavailable" : on ? "On" : "Off"}
        <Switch
          aria-label={plugin.name}
          aria-describedby={detailsId}
          checked={on}
          disabled={!availability.ok}
          onCheckedChange={onToggle}
        />
      </label>
    </li>
  )
}

const TIER_TEXT: Record<PluginTier, string> = {
  data: "It contains no code.",
  declarative: "It contains no code and reuses Rocky's own views.",
  "sandboxed-ui": "Its code runs in an isolated frame.",
  "trusted-worker": "Its code runs outside the isolated frame.",
}

/** What a manifest's permissions let a plugin do, in plain words. */
function accessOf(permissions: readonly string[]): string {
  if (permissions.length === 0) return "Asks for no permissions."
  const vault = [
    ...(permissions.includes("vault:read") ? ["read"] : []),
    ...(permissions.includes("vault:write") ? ["create", "change"] : []),
  ]
  const hosts = permissions.flatMap((permission) =>
    permission.startsWith("network:")
      ? permission.slice("network:".length).split(",")
      : [],
  )
  return `Can ${listOf([
    ...(vault.length > 0 ? [`${listOf(vault)} files in this vault`] : []),
    ...(hosts.length > 0 ? [`connect to ${listOf(hosts)}`] : []),
    ...(permissions.includes("clipboard") ? ["copy to the clipboard"] : []),
    ...(permissions.includes("open-external")
      ? ["open links outside Rocky"]
      : []),
    ...(permissions.includes("link-picker")
      ? ["ask you to choose a file to link to"]
      : []),
  ])}.`
}

/** What turning a plugin on adds, or "" when its manifest lists nothing. */
function contributionsOf({ contributes }: PluginManifest): string {
  const parts = []
  const extensions = contributes.documentTypes.flatMap(
    (type) => type.extensions,
  )
  if (extensions.length > 0) {
    const more = extensions.length - 4
    parts.push(
      `Opens ${more > 1 ? `${extensions.slice(0, 4).join(", ")} and ${more} more kinds of file` : `${listOf(extensions)} files`}.`,
    )
  }
  const adds = [
    ...(contributes.tools ?? []).map((tool) => `the ${tool.name} tool`),
    ...(contributes.commands?.length
      ? [
          contributes.commands.length === 1
            ? "a command"
            : `${contributes.commands.length} commands`,
        ]
      : []),
  ]
  if (adds.length > 0) parts.push(`Adds ${listOf(adds)}.`)
  return parts.join(" ")
}

/** `a`, `a and b`, `a, b and c`. */
function listOf(items: readonly string[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`
}

const WINDOW_FRAMES: { value: WindowFrame; label: string }[] = [
  { value: "hidden", label: "Hidden: the tabs are the top of the window" },
  { value: "rocky", label: "Rocky frame: a title bar in Rocky's colors" },
  { value: "native", label: "Native frame: your desktop's title bar" },
]

/** This device's window frame (ADR-0033), which every vault shares. */
function WindowFrameSetting({ host, restart }: AppWindow) {
  const [frame, setFrame] = useState(host.nextFrame)
  const [error, setError] = useState<string>()

  async function choose(chosen: WindowFrame) {
    setFrame(chosen)
    try {
      await host.chooseFrame(chosen)
      setError(undefined)
    } catch (cause) {
      setFrame(host.nextFrame)
      setError(`The window frame could not be saved: ${String(cause)}`)
    }
  }

  return (
    <div className="flex flex-col items-start gap-3">
      <Choice
        legend="Window frame"
        help="Applies to every vault on this device, after Rocky restarts."
        value={frame}
        options={WINDOW_FRAMES}
        onChange={(chosen) => void choose(chosen)}
      />
      {frame !== host.frame && (
        <Button variant="outline" size="sm" onClick={() => void restart()}>
          Restart now
        </Button>
      )}
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </div>
  )
}

/** A checkbox or radio button with its label, easy to hit. */
const OPTION = "flex min-h-6 w-fit cursor-pointer items-center gap-2"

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
  const helpId = useId()
  const stored = settings[setting.key]
  const help = SETTING_HELP[setting.key]
  if (setting.type === "boolean") {
    return (
      <div>
        <label className={OPTION}>
          <input
            type="checkbox"
            className="accent-primary"
            aria-describedby={help && helpId}
            checked={typeof stored === "boolean" ? stored : setting.default}
            onChange={(event) =>
              onChange({ ...settings, [setting.key]: event.target.checked })
            }
          />
          {setting.title}
        </label>
        {help && (
          <p id={helpId} className="text-muted-foreground text-xs">
            {help}
          </p>
        )}
      </div>
    )
  }
  return (
    <Choice
      legend={setting.title}
      help={help}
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
    <Section
      title="CSS snippets"
      help="Add CSS files to .rocky/snippets/ to style this vault."
    >
      {snippets.map((snippet) => (
        <label key={snippet.name} className={OPTION}>
          <input
            type="checkbox"
            className="accent-primary"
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
      ))}
    </Section>
  )
}

function Choice<T extends string>({
  legend,
  help,
  value,
  options,
  onChange,
}: {
  legend: string
  help?: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <Section title={legend} help={help}>
      {options.map((option) => (
        <label key={option.value} className={OPTION}>
          <input
            type="radio"
            className="accent-primary"
            name={legend}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </Section>
  )
}
