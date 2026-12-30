import type { Client, PropertyUse, VaultRef } from "@rocky/client"
import {
  Autocomplete,
  type SuggestionGroup,
} from "@rocky/ui/components/autocomplete"
import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useState,
} from "react"

import { readIsoDate } from "./iso-date.ts"

/** The keys Rocky gives meaning to, suggested before any note has them. */
const RESERVED = ["title", "aliases", "tags", "icon", "cssclasses", "parents"]

/** How many suggestions are listed: typing finds the others. */
const SHOWN = 100

const PropertyUsesContext = createContext<{
  /** The properties in the vault; nothing while its notes are not read. */
  uses: readonly PropertyUse[] | undefined
  /** Has them read, and again as the vault changes, until the result runs. */
  want: () => () => void
}>({ uses: undefined, want: () => () => {} })

/** Gives the properties panels what the vault's notes have in theirs. */
export function PropertyUsesProvider({
  client,
  vault,
  revision,
  children,
}: {
  client: Client | undefined
  vault: VaultRef | undefined
  /** Changes when the vault's content does, to read them again. */
  revision: number
  children: ReactNode
}) {
  const [wanting, setWanting] = useState(0)
  const [read, setRead] = useState<{
    vault: VaultRef
    uses: readonly PropertyUse[]
  }>()
  const wanted = wanting > 0
  useEffect(() => {
    if (!client || !vault || !wanted) return
    let stale = false
    client.listProperties().then(
      (uses) => {
        if (!stale) setRead({ vault, uses })
      },
      // Only suggestions: what is known stays, and the next field asks again.
      (cause: unknown) =>
        console.warn(`The properties could not be listed: ${String(cause)}`),
    )
    return () => {
      stale = true
    }
    // A new revision means the vault changed, so what was read may be old.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [client, vault, revision, wanted])
  const [want] = useState(() => () => {
    setWanting((count) => count + 1)
    return () => setWanting((count) => count - 1)
  })
  const uses = read && read.vault === vault ? read.uses : undefined
  const value = useMemo(() => ({ uses, want }), [uses, want])
  return <PropertyUsesContext value={value}>{children}</PropertyUsesContext>
}

/** The properties in the vault, kept up to date while suggestions are `open`. */
function usePropertyUses(open: boolean): readonly PropertyUse[] | undefined {
  const { uses, want } = use(PropertyUsesContext)
  useEffect(() => (open ? want() : undefined), [open, want])
  return uses
}

/**
 * Those of `items` with `query` in them, whatever its case: first those that
 * start with it, each part in the order it had.
 */
function matching(items: readonly string[], query: string): string[] {
  const wanted = query.trim().toLowerCase()
  if (!wanted) return items.slice(0, SHOWN)
  const starts: string[] = []
  const contains: string[] = []
  for (const item of items) {
    const at = item.toLowerCase().indexOf(wanted)
    if (at === 0) starts.push(item)
    else if (at > 0) contains.push(item)
  }
  return [...starts, ...contains].slice(0, SHOWN)
}

function Suggestions({
  children,
  value,
  items,
  onOpenChange,
  onPick,
}: {
  children: ReactElement
  value: string
  items: readonly string[]
  onOpenChange: (open: boolean) => void
  onPick: (item: string) => void
}) {
  const groups = useMemo((): SuggestionGroup[] => [{ items }], [items])
  return (
    <Autocomplete
      value={value}
      groups={groups}
      onPick={onPick}
      onOpenChange={onOpenChange}
      renderItem={(item) => (
        <span title={item} className="truncate">
          {item}
        </span>
      )}
    >
      {children}
    </Autocomplete>
  )
}

/** Suggests the vault's property keys for the field `children`, a new one's. */
export function KeySuggestions({
  children,
  value,
  taken,
  onPick,
}: {
  children: ReactElement
  value: string
  /** The keys the note has. */
  taken: readonly string[]
  onPick: (key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const uses = usePropertyUses(open)
  const items = useMemo(() => {
    if (!open) return []
    const used = (uses ?? []).map(({ key }) => key)
    const known = new Set(used)
    const keys = [...used, ...RESERVED.filter((key) => !known.has(key))]
    const left = new Set([...taken, value.trim()])
    return matching(
      keys.filter((key) => !left.has(key)),
      value,
    )
  }, [open, uses, taken, value])
  return (
    <Suggestions
      value={value}
      items={items}
      onOpenChange={setOpen}
      onPick={onPick}
    >
      {children}
    </Suggestions>
  )
}

type Range = { from: number; to: number }

/**
 * The item of `text`, a list, that is being typed at `caret`: also with a space
 * after it, which may go on. Empty between two items.
 */
function itemAt(text: string, items: readonly Range[], caret: number): Range {
  const at = items.find(
    ({ from, to }) =>
      from <= caret && (caret <= to || !text.slice(to, caret).trim()),
  )
  return at
    ? { from: at.from, to: Math.max(at.to, caret) }
    : { from: caret, to: caret }
}

/**
 * Suggests the values the vault has under the key `name` for the field
 * `children`. In a list the item at the caret is completed; before anything is
 * typed, what is picked is added to it.
 */
export function ValueSuggestions({
  children,
  name,
  value,
  typed,
  items: ranges,
  caret,
  onPick,
}: {
  children: ReactElement
  name: string
  value: string
  /** Whether `value` is being typed: what was there before filters nothing. */
  typed: boolean
  /** Where the items of `value` are, when it is a list. */
  items: readonly Range[] | undefined
  caret: number
  /** Called with the new value, the item put in it and where that ends. */
  onPick: (value: string, item: string, end: number) => void
}) {
  const [open, setOpen] = useState(false)
  const uses = usePropertyUses(open)
  const place = !ranges
    ? { from: 0, to: value.length }
    : typed
      ? itemAt(value, ranges, caret)
      : { from: value.trimEnd().length, to: value.length }
  const current = value.slice(place.from, place.to)
  // A link's name is chosen in the link picker, and a date in the calendar.
  const elsewhere =
    current.trimStart().startsWith("[[") ||
    (!ranges && readIsoDate(value) !== undefined)
  const query = typed ? current : ""
  const items = useMemo(() => {
    if (!open || elsewhere) return []
    const used = uses?.find(({ key }) => key === name)?.values ?? []
    const left = new Set(
      (ranges ?? [{ from: 0, to: value.length }]).map(({ from, to }) =>
        value.slice(from, to).trim(),
      ),
    )
    const offered = used
      .map((one) => one.value)
      .filter(
        (one) =>
          !left.has(one.trim()) &&
          !one.trimStart().startsWith("[[") &&
          readIsoDate(one) === undefined,
      )
    return matching(offered, query)
  }, [open, elsewhere, uses, name, value, ranges, query])
  return (
    <Suggestions
      value={value}
      items={items}
      onOpenChange={setOpen}
      onPick={(item) => {
        const before = value.slice(0, place.from)
        const added = ranges && before.trim() && !current.trim()
        const gap = !added
          ? ""
          : !/,\s*$/.test(before)
            ? ", "
            : before.endsWith(",")
              ? " "
              : ""
        const start = before + gap + item
        onPick(start + value.slice(place.to), item, start.length)
      }}
    >
      {children}
    </Suggestions>
  )
}
