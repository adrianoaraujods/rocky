import type {
  Client,
  LinkTargetStyle,
  NameCollisions,
  Snippet,
  WorkspaceSettings,
} from "@rocky/client"
import { type ReactNode, useEffect, useState } from "react"

export type WorkspaceSettingsPanelProps = {
  client: Client
  /** The settings were saved; the tree may have changed with them. */
  onSaved?: (settings: WorkspaceSettings) => void
}

/**
 * The open vault's workspace settings (`.rocky/settings.json`). A change is
 * saved as soon as it is made. Each setting is one entry of `SETTINGS`.
 * Shown in a dialog, which provides its heading and close button.
 */
export function WorkspaceSettingsPanel({
  client,
  onSaved,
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
    } catch (cause) {
      setSettings(previous)
      if (previous) onSaved?.(previous)
      setError(`The settings could not be saved: ${String(cause)}`)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      {settings && (
        <>
          {SETTINGS.map((setting) => (
            <div key={setting.key}>
              {setting.render(settings, (changed) => void save(changed))}
            </div>
          ))}
          <SnippetToggles
            settings={settings}
            snippets={snippets}
            onChange={(changed) => void save(changed)}
          />
        </>
      )}
    </div>
  )
}

type Setting = {
  key: keyof WorkspaceSettings & string
  render: (
    settings: WorkspaceSettings,
    change: (settings: WorkspaceSettings) => void,
  ) => ReactNode
}

/** Every workspace setting the panel shows, in order. */
const SETTINGS: Setting[] = [
  {
    key: "noteNameCollisions",
    render: (settings, change) => (
      <Choice<NameCollisions>
        legend="Notes with the same name"
        value={settings.noteNameCollisions}
        options={[
          { value: "warn", label: "Allow, with a warning" },
          { value: "block", label: "Don't allow" },
        ]}
        onChange={(noteNameCollisions) =>
          change({ ...settings, noteNameCollisions })
        }
      />
    ),
  },
  {
    key: "linkTarget",
    render: (settings, change) => (
      <Choice<LinkTargetStyle>
        legend="New link targets"
        value={settings.linkTarget}
        options={[
          { value: "shortest", label: "Shortest" },
          { value: "vault-root", label: "Vault-root path" },
          { value: "relative", label: "Relative to the note" },
        ]}
        onChange={(linkTarget) => change({ ...settings, linkTarget })}
      />
    ),
  },
  {
    key: "doubleBracket",
    render: (settings, change) => (
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={settings.doubleBracket}
          onChange={(event) =>
            change({ ...settings, doubleBracket: event.target.checked })
          }
        />
        Typing [[ opens the link picker
      </label>
    ),
  },
]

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
