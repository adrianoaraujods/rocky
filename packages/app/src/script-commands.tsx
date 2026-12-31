import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import { type FormEvent, use, useId, useState } from "react"

import { Section } from "./settings-section.tsx"
import { messageOf } from "./tab-state.tsx"
import { TemplateScriptsContext } from "./template-scripts.tsx"

/** The program that runs the scripts of each extension on this device. */
export function ScriptCommandsSetting() {
  const { commands, setCommands } = use(TemplateScriptsContext)
  const id = useId()
  const [extension, setExtension] = useState("")
  const [command, setCommand] = useState("")
  const [error, setError] = useState<string>()
  if (!commands) return null

  async function save(next: Record<string, string>): Promise<boolean> {
    try {
      await setCommands(next)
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
    if (await save({ ...commands, [key]: command.trim() })) {
      setExtension("")
      setCommand("")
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
                // What could not be saved shows as it was.
                key={`${value} ${error}`}
                label={`Command for ${key}`}
                saved={value}
                onSave={(typed) => void save({ ...commands, [key]: typed })}
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove ${key}`}
                onClick={() => {
                  const { [key]: _, ...others } = commands
                  void save(others)
                }}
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

/** A command, saved as the user leaves the field or presses Enter. */
function CommandField({
  label,
  saved,
  onSave,
}: {
  label: string
  saved: string
  onSave: (typed: string) => void
}) {
  const [typed, setTyped] = useState(saved)
  function save() {
    const command = typed.trim()
    if (!command) setTyped(saved)
    else if (command !== saved) onSave(command)
  }
  return (
    <Input
      aria-label={label}
      className="flex-1 font-mono"
      autoCapitalize="none"
      spellCheck={false}
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save()
      }}
    />
  )
}
