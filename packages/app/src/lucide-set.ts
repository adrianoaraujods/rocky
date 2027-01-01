// All of Lucide, which is large. Import it only through `lucide-icons.ts`,
// which loads it when an icon is asked for by name.

import * as lucide from "lucide-react"

export type NamedIcon = { name: string; Icon: lucide.LucideIcon }

/** `BookOpen` as `book-open`, `Grid3x3` as `grid-3x3`. */
function kebab(name: string): string {
  return name
    .replace(/([a-z\d])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])(?=[A-Z\d])/g, "$1-")
    .replace(/([a-zA-Z]{2})(\d)/g, "$1-$2")
    .toLowerCase()
}

const squashed = (name: string) => name.replaceAll("-", "").toLowerCase()

const icons = Object.entries(lucide.icons).map(([key, Icon]) => ({
  key,
  named: { name: kebab(key), Icon },
}))

/** The name of each icon, in order. */
export const iconNames: readonly string[] = icons
  .map(({ named }) => named.name)
  .toSorted()

// `letters` and `letter-s` differ only in what a name may be written without,
// so what is written in full goes first.
const byName = new Map<string, NamedIcon>()
for (const { key, named } of icons) byName.set(key, named)
for (const { named } of icons) byName.set(named.name, named)
const add = (name: string, named: NamedIcon) => {
  if (!byName.has(name)) byName.set(name, named)
}
for (const { named } of icons) add(squashed(named.name), named)
// The names that icons had before.
const byIcon = new Map<unknown, NamedIcon>(
  icons.map(({ named }) => [named.Icon, named]),
)
for (const [key, Icon] of Object.entries(lucide)) {
  const named = byIcon.get(Icon)
  if (named) add(squashed(key), named)
}

/** The icon called `name`, in any case and as `book-open` or `BookOpen`. */
export function findIcon(name: string): NamedIcon | undefined {
  return (
    byName.get(name) ??
    byName.get(name.toLowerCase()) ??
    byName.get(squashed(name))
  )
}
