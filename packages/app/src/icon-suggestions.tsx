import {
  Autocomplete,
  type SuggestionGroup,
} from "@rocky/ui/components/autocomplete"
import { FileTextIcon } from "lucide-react"
import { type ReactElement, useMemo, useState } from "react"

import { useLucideSet } from "./lucide-icons.ts"
import { isShortText } from "./note-icon.ts"
import { IconOf, useIconsInUse } from "./note-icons.tsx"

/** How many icons are listed: typing finds the others. */
const ICONS_SHOWN = 100

/** The `icon` property that shows the icon `name`: `x` alone is a text. */
const valueFor = (name: string) => (isShortText(name) ? `lucide:${name}` : name)

const plain = (text: string) => text.toLowerCase().replaceAll(/[\s-]/g, "")

/** `items` with `query` in them, those that start with it first. */
function matching(items: readonly string[], query: string): string[] {
  const wanted = plain(query.replace(/^\s*lucide:/i, ""))
  const found = items.filter((item) => plain(item).includes(wanted))
  if (!wanted) return found
  const starts = (item: string) =>
    plain(item.replace(/^lucide:/i, "")).startsWith(wanted)
  return [...found.filter(starts), ...found.filter((item) => !starts(item))]
}

/**
 * Suggests icons for the field `children` of an `icon` property: those that
 * notes in the vault have, and all there are by name, each with its picture.
 */
export function IconSuggestions({
  children,
  value,
  typed,
  onPick,
}: {
  children: ReactElement
  value: string
  /** Whether `value` is being typed: what was there before filters nothing. */
  typed: boolean
  onPick: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const set = useLucideSet(open)
  const used = useIconsInUse()
  const query = typed ? value : ""
  const groups = useMemo((): SuggestionGroup[] => {
    if (!open) return []
    const inVault = matching(used, query)
    const others = matching(set?.iconNames ?? [], query)
      .map(valueFor)
      .filter((name) => !inVault.includes(name))
    return [
      { label: "In this vault", items: inVault },
      { label: "Icons", items: others.slice(0, ICONS_SHOWN) },
    ]
  }, [open, used, set, query])
  return (
    <Autocomplete
      value={value}
      groups={groups}
      onPick={onPick}
      onOpenChange={setOpen}
      renderItem={(item) => (
        <>
          <IconOf
            value={item}
            otherwise={FileTextIcon}
            className="size-4 shrink-0"
          />
          <span className="truncate">{item}</span>
        </>
      )}
    >
      {children}
    </Autocomplete>
  )
}
