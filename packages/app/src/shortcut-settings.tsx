import type { WorkspaceSettings } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import { type KeyboardEvent, useId, useState } from "react"

import type { PluginManifest } from "./plugins.ts"
import {
  buildRegistry,
  type RegisteredCommand,
  type RegisteredKeybinding,
  scopeOf,
} from "./registry.ts"
import { Section } from "./settings-section.tsx"
import {
  isShortcut,
  modName,
  ownShortcuts,
  pressedShortcut,
  sameShortcut,
  shortcutLabel,
  withoutShortcuts,
  withShortcut,
} from "./shortcut-keys.ts"
import { TAKES_SHORTCUTS } from "./use-shortcuts.ts"

/** Keys that are no try at a shortcut: they move on, or go with another. */
const OTHER_KEYS = new Set([
  "Tab",
  "Escape",
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "CapsLock",
])

/**
 * Every command of the plugins that are on, with its shortcut, which the user
 * can change, remove or reset. Those this app cannot run (`offers`) are left
 * out.
 */
export function Shortcuts({
  plugins,
  offers = () => true,
  settings,
  onChange,
}: {
  plugins: readonly PluginManifest[]
  offers?: (runs: string) => boolean
  settings: WorkspaceSettings
  onChange: (settings: WorkspaceSettings) => void
}) {
  const [filter, setFilter] = useState("")
  const [error, setError] = useState<{ command: string; text: string }>()
  const { enabledPlugins } = settings
  const original = buildRegistry(plugins, enabledPlugins).keybindings
  const { commands, keybindings } = buildRegistry(
    plugins,
    enabledPlugins,
    settings,
  )
  const own = ownShortcuts(settings)

  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  const groups = plugins.flatMap((plugin) => {
    const shown = commands.filter((command) => {
      if (command.pluginId !== plugin.id || !offers(command.runs)) return false
      const text = [
        command.title,
        plugin.name,
        command.shortcut ?? "",
        ...(command.keywords ?? []),
      ]
        .join(" ")
        .toLowerCase()
      return words.every((word) => text.includes(word))
    })
    return shown.length > 0 ? [{ plugin, commands: shown }] : []
  })

  /** Gives `command` a key; null for none, undefined for the original one. */
  function change(command: string, key: string | null | undefined) {
    const first = original.find((binding) => binding.command === command)?.key
    const wanted = key === undefined ? first : key
    const taken =
      wanted &&
      keybindings.find(
        (binding) =>
          binding.command !== command && sameShortcut(binding.key, wanted),
      )
    if (taken) {
      const title = commands.find(({ id }) => id === taken.command)?.title
      setError({
        command,
        text: `${shortcutLabel(wanted)} is already assigned to ${title ?? taken.command}.`,
      })
      return
    }
    setError(undefined)
    const isOriginal = key && first && sameShortcut(key, first)
    onChange(withShortcut(settings, command, isOriginal ? undefined : key))
  }

  function record(command: string, event: KeyboardEvent) {
    if (OTHER_KEYS.has(event.key)) return
    const key = pressedShortcut(event.nativeEvent)
    if (!key || !isShortcut(key, scopeOf(command, original))) {
      setError({
        command,
        text: `Press ${modName()} or Alt with a letter, digit or sign, or a function key.`,
      })
      return
    }
    event.stopPropagation()
    event.preventDefault()
    if (!event.repeat) change(command, key)
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground text-xs">
          Focus a shortcut and press the new keys: {modName()} or Alt with
          another key, or a function key.
        </p>
        <div className="flex items-center gap-2">
          <Input
            type="search"
            aria-label="Filter shortcuts"
            placeholder="Filter by command, plugin or keys"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={own.size === 0}
            onClick={() => {
              setError(undefined)
              onChange(withoutShortcuts(settings))
            }}
          >
            Reset all
          </Button>
        </div>
      </div>
      {groups.map(({ plugin, commands: shown }) => (
        <Section key={plugin.id} title={plugin.name}>
          {shown.map((command) => (
            <ShortcutRow
              key={command.id}
              command={command}
              binding={keybindings.find(
                (binding) => binding.command === command.id,
              )}
              isOwn={own.has(command.id)}
              error={error?.command === command.id ? error.text : undefined}
              onKeyDown={(event) => record(command.id, event)}
              onLeave={() => setError(undefined)}
              onRemove={() => change(command.id, null)}
              onReset={() => change(command.id, undefined)}
            />
          ))}
        </Section>
      ))}
      {groups.length === 0 && (
        <p className="text-muted-foreground">No commands found.</p>
      )}
    </div>
  )
}

function ShortcutRow({
  command,
  binding,
  isOwn,
  error,
  onKeyDown,
  onLeave,
  onRemove,
  onReset,
}: {
  command: RegisteredCommand
  binding: RegisteredKeybinding | undefined
  /** Whether the user chose or removed it. */
  isOwn: boolean
  error?: string
  onKeyDown: (event: KeyboardEvent) => void
  onLeave: () => void
  onRemove: () => void
  onReset: () => void
}) {
  const errorId = useId()
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-end gap-x-2">
        <label className="flex min-w-0 flex-1 basis-72 items-center justify-between gap-x-2">
          <span className="min-w-0">{command.title}</span>
          <Input
            readOnly
            {...TAKES_SHORTCUTS}
            value={binding ? shortcutLabel(binding.key) : ""}
            placeholder="None"
            className="w-40 shrink-0"
            aria-invalid={error !== undefined}
            aria-describedby={error && errorId}
            onKeyDown={onKeyDown}
            onBlur={onLeave}
          />
        </label>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Remove shortcut: ${command.title}`}
          disabled={!binding}
          onClick={onRemove}
        >
          Remove
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Reset shortcut: ${command.title}`}
          disabled={!isOwn}
          onClick={onReset}
        >
          Reset
        </Button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </div>
  )
}
