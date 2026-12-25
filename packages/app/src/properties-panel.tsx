import type { NoteProperties, Property, PropertyValue } from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import { PlusIcon, XIcon } from "lucide-react"
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react"

/** Reserved properties that hold a list of text (ADR-0020). */
const LISTS: ReadonlySet<string> = new Set([
  "aliases",
  "tags",
  "parents",
  "cssclasses",
])

// A field reads as text until it is pointed at or edited. Its border is only
// ever recoloured, so nothing moves when it is.
const FIELD =
  "truncate border-transparent bg-transparent not-read-only:hover:border-input focus-visible:ring-2 pointer-coarse:not-read-only:border-input"

// The name over the value in a narrow panel, beside it otherwise.
const ROW = "group/row grid grid-cols-1 items-start gap-x-2 @xs:grid-cols-4"

export type PropertiesPanelProps = {
  read: NoteProperties
  /** True in read mode: the properties are shown but cannot be changed. */
  readOnly: boolean
  /** Why the last edit could not be written, if it could not. */
  writeError?: string
  /**
   * Whether the note has a source view, where what cannot be edited here is.
   * A drawing has none.
   */
  source?: boolean
  /** Called with every property, in order, after an edit, which was to `key`. */
  onChange: (properties: Property[], key: string) => void
}

/**
 * A note's properties, shown above the note in place of its YAML header and
 * edited in place. Each edit hands back the whole list, which the note
 * writes into its header.
 */
export function PropertiesPanel({
  read,
  readOnly,
  writeError,
  source = true,
  onChange,
}: PropertiesPanelProps) {
  const { properties, error } = read
  // The property the last edit was to, which a failed write is shown beside.
  const [edited, setEdited] = useState<string>()
  // The last property added, as typed, to give back when it is not saved.
  const [added, setAdded] = useState<{ name: string; value: string }>()
  // A header that could not be read in full is fixed in source view, so an
  // edit never overwrites what the panel could not show. Without that view, one
  // that was read, with a property of the wrong kind, is fixed here.
  const locked =
    readOnly || (error !== null && (source || properties.length === 0))

  if (properties.length === 0 && !error && readOnly) return null

  const change = (key: string, value: PropertyValue) => {
    setEdited(key)
    onChange(
      properties.some((property) => property.key === key)
        ? properties.map((property) =>
            property.key === key ? { key, value } : property,
          )
        : [...properties, { key, value }],
      key,
    )
  }
  const remove = (key: string, event: MouseEvent<HTMLElement>) => {
    // The button goes with its row, so focus moves to a field that stays.
    const row = event.currentTarget.closest("[data-property]")
    const next =
      row?.nextElementSibling ??
      row?.previousElementSibling ??
      row?.closest("section")?.querySelector("form")
    next?.querySelector("input")?.focus()
    setEdited(key)
    onChange(
      properties.filter((property) => property.key !== key),
      key,
    )
  }
  const saveError =
    writeError && `The properties could not be saved: ${writeError}`
  const beside = properties.some((property) => property.key === edited)
  const failedAdd =
    saveError && !beside && added && added.name === edited
      ? { ...added, error: saveError }
      : undefined

  return (
    <section
      aria-label="Properties"
      className="@container -mx-2 border-b pb-3 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 pb-1 break-words">
          The properties could not be read: {error.message}.
          {source && " Fix them in source view."}
        </p>
      )}
      {saveError && !beside && !failedAdd && (
        <FieldError>{saveError}</FieldError>
      )}
      {properties.length > 0 && (
        <dl className="flex flex-col gap-0.5">
          {properties.map(({ key, value }) => (
            <div key={key} data-property="" className={ROW}>
              <dt
                title={key}
                className="text-muted-foreground truncate px-2 pt-1 @xs:py-1.5"
              >
                {key}
              </dt>
              <PropertyField
                name={key}
                value={value}
                readOnly={locked}
                source={source}
                error={key === edited ? saveError : undefined}
                onCommit={(next) => change(key, next)}
                onRemove={(event) => remove(key, event)}
              />
            </div>
          ))}
        </dl>
      )}
      {!locked && (
        <NewProperty
          taken={properties.map((property) => property.key)}
          failed={failedAdd}
          onAdd={(name, text) => {
            setAdded({ name, value: text })
            change(name, parse(name, text, undefined))
          }}
        />
      )}
    </section>
  )
}

/** What went wrong with a field, right under it. */
function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p
      id={id}
      role="alert"
      className="text-destructive px-2 py-0.5 text-xs break-words"
    >
      {children}
    </p>
  )
}

/** A property's value as one line of text. */
function show(value: PropertyValue): string {
  if (value === null) return ""
  if (Array.isArray(value) && value.every(isScalar))
    return value.map((item) => show(item)).join(", ")
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

function isScalar(value: PropertyValue): boolean {
  return value === null || typeof value !== "object"
}

/**
 * The value typed for `key`, given what it held before: lists split at
 * commas, and numbers and true/false keep their kind.
 */
function parse(
  key: string,
  text: string,
  before: PropertyValue | undefined,
): PropertyValue {
  const trimmed = text.trim()
  if (LISTS.has(key) || Array.isArray(before))
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  if (trimmed === "" && (before === null || before === undefined)) return null
  // It is text even when it is all digits (ADR-0020).
  if (key === "title") return text
  const number = Number(trimmed)
  if (
    (typeof before === "number" || before === undefined) &&
    trimmed !== "" &&
    Number.isFinite(number)
  )
    return number
  if (
    (typeof before === "boolean" || before === undefined) &&
    (trimmed === "true" || trimmed === "false")
  )
    return trimmed === "true"
  return text
}

type PropertyFieldProps = {
  name: string
  value: PropertyValue
  readOnly: boolean
  source: boolean
  /** Why this property's last edit could not be saved. */
  error?: string
  onCommit: (value: PropertyValue) => void
  onRemove: (event: MouseEvent<HTMLElement>) => void
}

/** One property's value; Enter or leaving the field saves it. */
function PropertyField({
  name,
  value,
  readOnly,
  source,
  error,
  onCommit,
  onRemove,
}: PropertyFieldProps) {
  const errorId = useId()
  const saved = show(value)
  // Nested mappings and lists are edited in source view.
  const nested =
    !isScalar(value) && !(Array.isArray(value) && value.every(isScalar))
  // What is typed and not saved yet, and what was last sent to be saved.
  const [draft, setDraft] = useState<string>()
  const [sent, setSent] = useState<string>()
  // The saved text replaces a draft only once that draft is what was sent:
  // typing on while a save is under way is kept.
  const [seen, setSeen] = useState(saved)
  if (seen !== saved) {
    setSeen(saved)
    if (draft === sent) setDraft(undefined)
  }
  // A failed save keeps the text that could not be saved, to try again.
  const shown = draft ?? (error ? sent : undefined) ?? saved

  const commit = (retry: boolean) => {
    if (readOnly || nested) return
    if (draft === undefined && !(retry && error)) return
    if (!retry && draft === sent && error) return
    const next = parse(name, shown, value)
    // The same value, written another way ("a,b" for "a, b").
    if (show(next) === saved && !error) {
      setDraft(undefined)
      return
    }
    setDraft(shown)
    setSent(shown)
    onCommit(next)
  }

  return (
    <dd className="min-w-0 @xs:col-span-3">
      <div className="flex items-center gap-1">
        <Input
          aria-label={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          title={nested && source ? "Edit this property in source view" : shown}
          value={shown}
          readOnly={readOnly || nested}
          className={FIELD}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={() => commit(false)}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === "Enter") commit(true)
            else if (event.key === "Escape") {
              // What closes with Escape stays while there was something to undo.
              if (shown !== saved) event.preventDefault()
              setDraft(undefined)
              setSent(undefined)
            }
          }}
        />
        {!readOnly && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${name}`}
            title={`Remove ${name}`}
            // Out of the way until its row is in use, where there is a
            // pointer that can hover; its place is always kept.
            className="text-muted-foreground pointer-fine:not-group-hover/row:not-group-focus-within/row:opacity-0"
            onClick={onRemove}
          >
            <XIcon />
          </Button>
        )}
      </div>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </dd>
  )
}

/** A name and a value for a new property. */
function NewProperty({
  taken,
  failed,
  onAdd,
}: {
  /** The names the note already has. */
  taken: readonly string[]
  /** The property last added, when it could not be saved. */
  failed?: { name: string; value: string; error: string }
  onAdd: (name: string, value: string) => void
}) {
  const errorId = useId()
  const nameField = useRef<HTMLInputElement>(null)
  const [name, setName] = useState("")
  const [value, setValue] = useState("")
  const [error, setError] = useState<string>()
  const [seen, setSeen] = useState(failed?.error)
  if (seen !== failed?.error) {
    setSeen(failed?.error)
    if (failed) {
      setName(failed.name)
      setValue(failed.value)
      setError(failed.error)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const key = name.trim()
    if (!key && !value.trim()) return
    nameField.current?.focus()
    if (!key) return setError("Give the property a name.")
    if (taken.includes(key))
      return setError(`This note already has “${key}”. Change it above.`)
    onAdd(key, value)
    setName("")
    setValue("")
  }

  const undo = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return
    if (!name && !value) return
    event.preventDefault()
    setName("")
    setValue("")
    setError(undefined)
  }

  return (
    <form className={ROW} onSubmit={submit}>
      <div className="min-w-0">
        <Input
          ref={nameField}
          aria-label="New property name"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder="Add property"
          value={name}
          className={FIELD}
          onKeyDown={undo}
          onChange={(event) => {
            setName(event.currentTarget.value)
            setError(undefined)
          }}
        />
        {error && <FieldError id={errorId}>{error}</FieldError>}
      </div>
      <div className="flex items-center gap-1 @xs:col-span-3">
        <Input
          aria-label="New property value"
          placeholder="Value"
          value={value}
          className={FIELD}
          onKeyDown={undo}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon-sm"
          aria-label="Add property"
          title="Add property"
          className="text-muted-foreground"
        >
          <PlusIcon />
        </Button>
      </div>
    </form>
  )
}
