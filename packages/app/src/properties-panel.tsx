import type { NoteProperties, Property, PropertyValue } from "@rocky/client";
import { Button } from "@rocky/ui/components/button";
import { PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useState } from "react";

/** Reserved properties that hold a list of text (ADR-0020). */
const LISTS: ReadonlySet<string> = new Set([
  "aliases",
  "tags",
  "parents",
  "cssclasses",
]);

const INPUT =
  "border-input bg-transparent focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full min-w-0 rounded-md border px-2 text-sm outline-none focus-visible:ring-2 read-only:border-transparent";

export type PropertiesPanelProps = {
  read: NoteProperties;
  /** True in read mode: the properties are shown but cannot be changed. */
  readOnly: boolean;
  /** Why the last edit could not be written, if it could not. */
  writeError?: string;
  /** Called with every property, in order, after an edit. */
  onChange: (properties: Property[]) => void;
};

/**
 * A note's properties, shown above the note in place of its YAML header and
 * edited in place. Each edit hands back the whole list, which the note
 * writes into its header.
 */
export function PropertiesPanel({
  read,
  readOnly,
  writeError,
  onChange,
}: PropertiesPanelProps) {
  const { properties, error } = read;
  // A header that could not be read in full is fixed in source view, so an
  // edit never overwrites what the panel could not show.
  const locked = readOnly || error !== null;

  if (properties.length === 0 && !error && readOnly) return null;

  const change = (key: string, value: PropertyValue) =>
    onChange(
      properties.some((property) => property.key === key)
        ? properties.map((property) =>
            property.key === key ? { key, value } : property,
          )
        : [...properties, { key, value }],
    );
  const remove = (key: string) =>
    onChange(properties.filter((property) => property.key !== key));

  return (
    <section
      aria-label="Properties"
      className="flex flex-col gap-2 rounded-lg border p-3 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive">
          The properties could not be read: {error.message}. Fix them in source
          view.
        </p>
      )}
      {writeError && (
        <p role="alert" className="text-destructive">
          The properties could not be saved: {writeError}
        </p>
      )}
      {properties.length > 0 && (
        <dl className="grid grid-cols-3 items-center gap-x-3 gap-y-1">
          {properties.map(({ key, value }) => (
            <div key={key} className="contents">
              <dt className="text-muted-foreground truncate">{key}</dt>
              <dd className="col-span-2 flex items-center gap-1">
                <PropertyField
                  name={key}
                  value={value}
                  readOnly={locked}
                  onCommit={(next) => change(key, next)}
                />
                {!locked && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${key}`}
                    title={`Remove ${key}`}
                    onClick={() => remove(key)}
                  >
                    <XIcon />
                  </Button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!locked && <NewProperty onAdd={change} />}
    </section>
  );
}

/** A property's value as one line of text. */
function show(value: PropertyValue): string {
  if (value === null) return "";
  if (Array.isArray(value) && value.every(isScalar))
    return value.map((item) => show(item)).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function isScalar(value: PropertyValue): boolean {
  return value === null || typeof value !== "object";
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
  const trimmed = text.trim();
  if (LISTS.has(key) || Array.isArray(before))
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  if (trimmed === "" && (before === null || before === undefined)) return null;
  const number = Number(trimmed);
  if (
    (typeof before === "number" || before === undefined) &&
    trimmed !== "" &&
    Number.isFinite(number)
  )
    return number;
  if (
    (typeof before === "boolean" || before === undefined) &&
    (trimmed === "true" || trimmed === "false")
  )
    return trimmed === "true";
  return text;
}

type PropertyFieldProps = {
  name: string;
  value: PropertyValue;
  readOnly: boolean;
  onCommit: (value: PropertyValue) => void;
};

/** One property's value; Enter or leaving the field saves it. */
function PropertyField({
  name,
  value,
  readOnly,
  onCommit,
}: PropertyFieldProps) {
  const shown = show(value);
  // Nested mappings and lists are edited in source view.
  const nested =
    !isScalar(value) && !(Array.isArray(value) && value.every(isScalar));

  const commit = (text: string) => {
    if (text !== shown) onCommit(parse(name, text, value));
  };

  return (
    <input
      // A new value from the header resets what the field shows.
      key={shown}
      aria-label={name}
      defaultValue={shown}
      readOnly={readOnly || nested}
      className={INPUT}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") commit(event.currentTarget.value);
        else if (event.key === "Escape") event.currentTarget.value = shown;
      }}
    />
  );
}

/** A name and a value for a new property. */
function NewProperty({
  onAdd,
}: {
  onAdd: (key: string, value: PropertyValue) => void;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const key = name.trim();
    if (!key) return;
    onAdd(key, parse(key, value, undefined));
    setName("");
    setValue("");
  };

  return (
    <form className="grid grid-cols-3 items-center gap-x-3" onSubmit={submit}>
      <input
        aria-label="New property name"
        placeholder="Property"
        value={name}
        className={INPUT}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <div className="col-span-2 flex items-center gap-1">
        <input
          aria-label="New property value"
          placeholder="Value"
          value={value}
          className={INPUT}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon-sm"
          aria-label="Add property"
          title="Add property"
        >
          <PlusIcon />
        </Button>
      </div>
    </form>
  );
}
