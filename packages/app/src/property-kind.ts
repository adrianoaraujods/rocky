import type { PropertyValue } from "@rocky/client"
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

import { readIsoDate } from "./iso-date.ts"
import { isScalar, propertyPieces } from "./property-links.ts"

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

const TEXT: PropertyKind = { name: "Text", Icon: TextIcon }
const NUMBER: PropertyKind = { name: "Number", Icon: HashIcon }
const CHECKBOX: PropertyKind = { name: "Checkbox", Icon: SquareCheckIcon }
const DATE: PropertyKind = { name: "Date", Icon: CalendarIcon }
const DATE_TIME: PropertyKind = { name: "Date & time", Icon: CalendarClockIcon }
const LIST: PropertyKind = { name: "List", Icon: ListIcon }
const LINK: PropertyKind = { name: "Link", Icon: LinkIcon }
const NESTED: PropertyKind = { name: "Nested values", Icon: BracesIcon }

/** What the property `key` holds, from its value in the parsed YAML. */
export function propertyKind(key: string, value: PropertyValue): PropertyKind {
  const reserved = RESERVED.get(key)
  if (reserved) return reserved
  if (value === null) return TEXT
  if (typeof value === "number") return NUMBER
  if (typeof value === "boolean") return CHECKBOX
  if (typeof value !== "string")
    return Array.isArray(value) && value.every(isScalar) ? LIST : NESTED
  // YAML has no dates or links of its own: they are text of a certain form.
  const date = readIsoDate(value)
  if (date) return date.time === undefined ? DATE : DATE_TIME
  const [piece, more] = propertyPieces(key, value.trim())
  return typeof piece === "object" && more === undefined ? LINK : TEXT
}
