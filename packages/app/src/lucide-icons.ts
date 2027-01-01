import { useEffect, useSyncExternalStore } from "react"

import type { NamedIcon } from "./lucide-set.ts"

/** All the icons there are, and how to find one. */
export type LucideSet = Pick<
  typeof import("./lucide-set.ts"),
  "findIcon" | "iconNames"
>

let set: LucideSet | undefined
let loading: Promise<LucideSet> | undefined
const listeners = new Set<() => void>()

/** Loads the icons; after a failure, the next call tries again. */
function load(): Promise<LucideSet> {
  loading ??= import("./lucide-set.ts").then(
    (loaded) => {
      set = loaded
      for (const listener of listeners) listener()
      return loaded
    },
    (cause: unknown) => {
      loading = undefined
      throw cause
    },
  )
  return loading
}

/** An icon to choose, and the words that find it besides its name. */
export type IconChoice = NamedIcon & { keywords: readonly string[] }

/** All the icons to choose from by name, with Lucide's own keywords. */
export async function loadIconChoices(): Promise<{
  icons: readonly IconChoice[]
  findIcon: LucideSet["findIcon"]
}> {
  const [{ iconNames, findIcon }, { default: words }] = await Promise.all([
    load(),
    import("./lucide-keywords.json"),
  ])
  // Lucide writes some names another way: `arrow-down-0-1` for `arrow-down-01`.
  const keywords = new Map(
    Object.entries(words).map(([name, list]) => [findIcon(name)?.name, list]),
  )
  const icons = iconNames.flatMap((name) => {
    const icon = findIcon(name)
    return icon
      ? [{ ...icon, keywords: keywords.get(name)?.split(", ") ?? [] }]
      : []
  })
  return { icons, findIcon }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The icons, once they are loaded, which they are when first `wanted`. */
export function useLucideSet(wanted: boolean): LucideSet | undefined {
  useEffect(() => {
    // The document type's icon stays when it fails.
    if (wanted) load().catch(() => {})
  }, [wanted])
  return useSyncExternalStore(subscribe, () => set)
}
