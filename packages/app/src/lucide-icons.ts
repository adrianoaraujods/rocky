import { useEffect, useSyncExternalStore } from "react"

/** All the icons there are, and how to find one. */
export type LucideSet = Pick<
  typeof import("./lucide-set.ts"),
  "findIcon" | "iconNames"
>

let set: LucideSet | undefined
let loading = false
const listeners = new Set<() => void>()

function load(): void {
  if (set || loading) return
  loading = true
  import("./lucide-set.ts")
    .then(
      (loaded) => {
        set = loaded
        for (const listener of listeners) listener()
      },
      // The document type's icon stays; the next one asked for tries again.
      () => {},
    )
    .finally(() => {
      loading = false
    })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The icons, once they are loaded, which they are when first `wanted`. */
export function useLucideSet(wanted: boolean): LucideSet | undefined {
  useEffect(() => {
    if (wanted) load()
  }, [wanted])
  return useSyncExternalStore(subscribe, () => set)
}
