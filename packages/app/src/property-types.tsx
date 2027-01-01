import {
  type Client,
  type PropertyHiding,
  type PropertyType,
  type PropertyTypes,
  type PropertyValue,
  RESERVED_PROPERTIES,
  type VaultRef,
} from "@rocky/client"
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react"

import { readIsoDate } from "./iso-date.ts"
import { isScalar } from "./property-links.ts"
import { useVaultAnswer } from "./use-vault-answer.ts"

const RESERVED: ReadonlySet<string> = new Set(RESERVED_PROPERTIES)

/** Whether Rocky gives `key` its meaning, and so what it holds. */
export const isReserved = (key: string) => RESERVED.has(key)

/** The type of a property, and where it comes from. */
export type KeyType = {
  /** Nothing is known to say it when it is not there. */
  type?: PropertyType
  /** The one the user chose. */
  chosen?: PropertyType
  /** What it is, or would be, without one that is chosen. */
  automatic?: PropertyType
  /** Whether it was chosen, here or in Obsidian: not worked out from notes. */
  fixed: boolean
}

/** Whether there is no value, or only an empty text. */
export const isBlank = (value: PropertyValue | undefined) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "")

/** The type of `value` alone; none for what is nested. */
function typeOfValue(value: PropertyValue): PropertyType | undefined {
  if (typeof value === "number") return "number"
  if (typeof value === "boolean") return "checkbox"
  if (typeof value === "string") {
    const date = readIsoDate(value)
    return !date ? "text" : date.time === undefined ? "date" : "datetime"
  }
  if (value === null) return "text"
  return Array.isArray(value) && value.every(isScalar) ? "list" : undefined
}

/**
 * The type of a key, from what the vault says of it and the `value` it has in
 * the note that shows it, undefined when it has none there yet.
 */
export function keyType(
  known: PropertyTypes | undefined,
  value: PropertyValue | undefined,
): KeyType {
  const { chosen, obsidian, used, notes = 0 } = known ?? {}
  // The only note that has a key says what it is, before it is saved too.
  const own =
    value !== undefined && (!used || (notes <= 1 && !isBlank(value)))
      ? typeOfValue(value)
      : used
  const automatic = obsidian ?? own
  return {
    type: chosen ?? automatic,
    chosen,
    automatic,
    fixed: (chosen ?? obsidian) !== undefined,
  }
}

const NAMES: Record<PropertyType, string> = {
  checkbox: "true or false",
  date: "a date",
  datetime: "a date",
  list: "a list",
  number: "a number",
  text: "text",
}

/** Why `value` does not fit a property of this type, if it does not. */
export function misfit(
  { type, fixed }: KeyType,
  value: PropertyValue,
): string | undefined {
  if (!type || isBlank(value)) return undefined
  const wanted = NAMES[type]
  if (typeof value === "object") {
    if (!Array.isArray(value) || !value.every(isScalar))
      return `This property is ${wanted}, but this note has nested values in it.`
    return type === "list"
      ? undefined
      : `This property is ${wanted}, but this note has a list in it.`
  }
  const text = String(value)
  const date = readIsoDate(text)
  if (type === "date" && date?.time !== undefined)
    return fixed
      ? "This property is a date, but this note has a time in it."
      : undefined
  const fits =
    type === "text" ||
    (type === "number" && Number.isFinite(Number(text))) ||
    (type === "checkbox" && (text === "true" || text === "false")) ||
    ((type === "date" || type === "datetime") && date !== undefined)
  return fits
    ? undefined
    : `This property is ${wanted}, but this note has “${text}” in it.`
}

type Types = {
  types: ReadonlyMap<string, PropertyTypes>
  want: () => () => void
  choose: (key: string, type: PropertyType | null) => Promise<void>
  hide: (key: string, hiding: PropertyHiding | null) => Promise<void>
}

const PropertyTypesContext = createContext<Types>({
  types: new Map(),
  want: () => () => {},
  choose: () => Promise.reject(new Error("no vault is open")),
  hide: () => Promise.reject(new Error("no vault is open")),
})

/** Gives every properties panel the types of the vault's properties, and which are hidden. */
export function PropertyTypesProvider({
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
  const [chosen, setChosen] = useState(0)
  const { answer, want } = useVaultAnswer(
    vault,
    `${revision} ${chosen}`,
    "The types of the properties",
    client && (() => client.propertyTypes()),
  )
  const choose = useCallback(
    async (key: string, type: PropertyType | null) => {
      if (!client) throw new Error("no vault is open")
      await client.setPropertyType(key, type)
      setChosen((count) => count + 1)
    },
    [client],
  )
  const hide = useCallback(
    async (key: string, hiding: PropertyHiding | null) => {
      if (!client) throw new Error("no vault is open")
      await client.setPropertyHidden(key, hiding)
      setChosen((count) => count + 1)
    },
    [client],
  )
  const value = useMemo(
    () => ({
      types: new Map(answer?.map((one) => [one.key, one])),
      want,
      choose,
      hide,
    }),
    [answer, want, choose, hide],
  )
  return <PropertyTypesContext value={value}>{children}</PropertyTypesContext>
}

/** The types of the vault's properties, kept up to date while this is shown. */
export function usePropertyTypes(): {
  /** That of `key`, which holds `value` in the note; none when reserved. */
  typeOf: (key: string, value: PropertyValue | undefined) => KeyType | undefined
  /** Chooses the type of `key` in every note; null is automatic. */
  choose: Types["choose"]
  /** When `key`, which can be reserved, is hidden; none when it always shows. */
  hidingOf: (key: string) => PropertyHiding | undefined
  /** Hides `key` in every note; null shows it. */
  hide: Types["hide"]
} {
  const { types, want, choose, hide } = use(PropertyTypesContext)
  useEffect(() => want(), [want])
  const typeOf = useCallback(
    (key: string, value: PropertyValue | undefined) =>
      isReserved(key) ? undefined : keyType(types.get(key), value),
    [types],
  )
  const hidingOf = useCallback((key: string) => types.get(key)?.hidden, [types])
  return { typeOf, choose, hidingOf, hide }
}
