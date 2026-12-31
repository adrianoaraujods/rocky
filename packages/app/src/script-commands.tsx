import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import { type FormEvent, use, useId, useRef, useState } from "react"

import { Section } from "./settings-section.tsx"
import { messageOf } from "./tab-state.tsx"
import {
  type ChangeCommands,
  TemplateScriptsContext,
} from "./template-scripts.tsx"

/** The program that runs the scripts of each extension on this device. */
export function ScriptCommandsSetting() {
  const { commands, problem, readCommands, changeCommands } = use(
    TemplateScriptsContext,
  )
  const id = useId()
  const [extension, setExtension] = useState("")
  const [command, setCommand] = useState("")
  const [error, setError] = useState<string>()
  if (problem !== undefined)
    return (
      <Section title="Template scripts">
        <p role="alert" className="text-destructive text-xs wrap-anywhere">
          The commands could not be read: {problem}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={readCommands}
        >
          Try again
        </Button>
      </Section>
    )
  if (!commands) return null

  async function save(change: ChangeCommands): Promise<boolean> {
    try {
      await changeCommands(change)
      setError(undefined)
      return true
    } catch (cause) {
      setError(`The commands could not be saved: ${messageOf(cause)}`)
      return false
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault()
    const key = `.${extension
      .trim()
      .replace(/^\*?\./, "")
      .toLowerCase()}`
    if (await save((now) => ({ ...now, [key]: command.trim() }))) {
      // What was typed meanwhile is for the next one.
      setExtension((now) => (now === extension ? "" : now))
      setCommand((now) => (now === command ? "" : now))
    }
  }

  return (
    <Section
      title="Template scripts"
      help="The program that runs the scripts of each kind, with its arguments if any, such as python3. These are for every vault on this device, and never kept in a vault."
    >
      <ul aria-label="Script commands" className="flex max-w-md flex-col gap-1">
        {Object.entries(commands)
          .toSorted(([one], [other]) => one.localeCompare(other))
          .map(([key, value]) => (
            <li key={key} className="flex items-center gap-2">
              <span className="w-16 shrink-0 truncate font-mono">{key}</span>
              <CommandField
                label={`Command for ${key}`}
                saved={value}
                onSave={(typed) => save((now) => ({ ...now, [key]: typed }))}
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove ${key}`}
                onClick={() =>
                  void save((now) =>
                    Object.fromEntries(
                      Object.entries(now).filter(([one]) => one !== key),
                    ),
                  )
                }
              >
                Remove
              </Button>
            </li>
          ))}
      </ul>
      <form
        className="mt-1 flex max-w-md items-center gap-2"
        onSubmit={(event) => void add(event)}
      >
        <Input
          aria-label="Extension to add"
          aria-describedby={error && `${id}-error`}
          className="w-16 shrink-0 font-mono"
          placeholder=".py"
          autoCapitalize="none"
          spellCheck={false}
          value={extension}
          onChange={(event) => setExtension(event.target.value)}
        />
        <Input
          aria-label="Its command"
          className="flex-1 font-mono"
          placeholder="python3"
          autoCapitalize="none"
          spellCheck={false}
          value={command}
          onChange={(event) => setCommand(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!extension.trim() || !command.trim()}
        >
          Add
        </Button>
      </form>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </Section>
  )
}

/**
 * A command, saved as the user leaves the field or presses Enter. What could not
 * be saved shows as it was.
 */
function CommandField({
  label,
  saved,
  onSave,
}: {
  label: string
  saved: string
  onSave: (typed: string) => Promise<boolean>
}) {
  // What is typed, until it is saved or refused.
  const [typed, setTyped] = useState<string>()
  // The command being saved last.
  const saving = useRef<string>(undefined)
  async function save() {
    if (typed === undefined) return
    const command = typed.trim()
    if (command === saving.current) return
    if (command && command !== (saving.current ?? saved)) {
      saving.current = command
      await onSave(command)
      // One typed after it is still to be saved.
      if (saving.current !== command) return
      saving.current = undefined
    }
    setTyped((now) => (now === typed ? undefined : now))
  }
  return (
    <Input
      aria-label={label}
      className="flex-1 font-mono"
      autoCapitalize="none"
      spellCheck={false}
      value={typed ?? saved}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={() => void save()}
      onKeyDown={(event) => {
        if (event.key === "Enter") void save()
      }}
    />
  )
}
