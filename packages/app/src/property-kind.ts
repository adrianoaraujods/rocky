import type { PropertyType, PropertyValue } from "@rocky/client"
import {
  BracesIcon,
  CalendarClockIcon,
  CalendarIcon,
  HashIcon,
  HeadingIcon,
  LinkIcon,
  ListIcon,
  type LucideIcon,
  PaintbrushIcon,
  ShapesIcon,
  SquareCheckIcon,
  TagsIcon,
  TextIcon,
  UserRoundPenIcon,
} from "lucide-react"

import { propertyPieces } from "./property-links.ts"
import { keyType } from "./property-types.tsx"

/** What a property holds, as the properties panel shows it before its key. */
export type PropertyKind = { name: string; Icon: LucideIcon }

/** Reserved properties mean the same whatever they hold. */
const RESERVED: ReadonlyMap<string, PropertyKind> = new Map([
  ["title", { name: "Title", Icon: HeadingIcon }],
  ["aliases", { name: "Aliases", Icon: UserRoundPenIcon }],
  ["icon", { name: "Icon", Icon: ShapesIcon }],
  ["cssclasses", { name: "CSS classes", Icon: PaintbrushIcon }],
  ["tags", { name: "Tags", Icon: TagsIcon }],
])

export const TYPE_KINDS: Record<PropertyType, PropertyKind> = {
  text: { name: "Text", Icon: TextIcon },
  number: { name: "Number", Icon: HashIcon },
  checkbox: { name: "Checkbox", Icon: SquareCheckIcon },
  date: { name: "Date", Icon: CalendarIcon },
  datetime: { name: "Date & time", Icon: CalendarClockIcon },
  list: { name: "List", Icon: ListIcon },
}
const LINK: PropertyKind = { name: "Link", Icon: LinkIcon }
const NESTED: PropertyKind = { name: "Nested values", Icon: BracesIcon }

/**
 * What the property `key` holds: its `type`, which without one is that of its
 * value in the parsed YAML.
 */
export function propertyKind(
  key: string,
  value: PropertyValue,
  type = keyType(undefined, value).type,
): PropertyKind {
  const reserved = RESERVED.get(key)
  if (reserved) return reserved
  if (!type) return NESTED
  if (type !== "text" || typeof value !== "string") return TYPE_KINDS[type]
  // YAML has no links of its own: they are text of a certain form.
  const [piece, more] = propertyPieces(key, value.trim())
  return typeof piece === "object" && more === undefined
    ? LINK
    : TYPE_KINDS.text
}
