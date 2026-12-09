import type { Client, NameCollisions, WorkspaceSettings } from "@rocky/client";
import { type ReactNode, useEffect, useState } from "react";

export type WorkspaceSettingsPanelProps = {
  client: Client;
  /** The settings were saved; the tree may have changed with them. */
  onSaved?: (settings: WorkspaceSettings) => void;
};

/**
 * The open vault's workspace settings (`.rocky/settings.json`). A change is
 * saved as soon as it is made. Each setting is one entry of `SETTINGS`.
 */
export function WorkspaceSettingsPanel({
  client,
  onSaved,
}: WorkspaceSettingsPanelProps) {
  const [settings, setSettings] = useState<WorkspaceSettings>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let current = true;
    client.readSettings().then(
      (read) => current && setSettings(read),
      (cause) =>
        current && setError(`The settings could not be read: ${String(cause)}`),
    );
    return () => {
      current = false;
    };
  }, [client]);

  async function save(changed: WorkspaceSettings) {
    const previous = settings;
    setSettings(changed);
    try {
      await client.writeSettings(changed);
      setError(undefined);
      onSaved?.(changed);
    } catch (cause) {
      setSettings(previous);
      setError(`The settings could not be saved: ${String(cause)}`);
    }
  }

  return (
    <section
      aria-label="Workspace settings"
      className="flex flex-col gap-3 rounded-md border p-2"
    >
      <h3 className="font-medium">Workspace settings</h3>
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      {settings &&
        SETTINGS.map((setting) => (
          <div key={setting.key}>
            {setting.render(settings, (changed) => void save(changed))}
          </div>
        ))}
    </section>
  );
}

type Setting = {
  key: keyof WorkspaceSettings & string;
  render: (
    settings: WorkspaceSettings,
    change: (settings: WorkspaceSettings) => void,
  ) => ReactNode;
};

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
];

function Choice<T extends string>({
  legend,
  value,
  options,
  onChange,
}: {
  legend: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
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
  );
}
