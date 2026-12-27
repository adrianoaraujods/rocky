/** Values kept to be shown again at once, the newest ones only. */
export type KeptAnswers<T> = {
  get(key: string): T | undefined
  /** Keeps `value`, as the newest, which takes `size` when that is given. */
  set(key: string, value: T, size?: number): void
  delete(key: string): void
  /** The value of `key` takes `size` by now. */
  resize(key: string, size: number): void
}

/** How many are kept, and how much they may take together, as text. */
const LIMITS = { count: 40, size: 64 * 1024 * 1024 }

/** About how much `value` takes: the length of the texts in it, mostly. */
export function sizeOf(value: unknown): number {
  if (typeof value === "string") return value.length
  if (typeof value !== "object" || value === null) return 8
  let size = 16
  for (const part of Object.values(value)) size += sizeOf(part)
  return size
}

/**
 * Keeps values until there are more than `count`, or they take more than `size`
 * together: a picture of a drawing can have photos in it. The newest stays
 * however large it is.
 */
export function keptAnswers<T>({
  count = LIMITS.count,
  size: most = LIMITS.size,
}: Partial<typeof LIMITS> = {}): KeptAnswers<T> {
  // The oldest is the first.
  const kept = new Map<string, { value: T; size: number }>()
  let total = 0

  function drop(key: string) {
    total -= kept.get(key)?.size ?? 0
    kept.delete(key)
  }
  function dropOldest() {
    for (const key of kept.keys()) {
      if (kept.size === 1 || (kept.size <= count && total <= most)) return
      drop(key)
    }
  }

  return {
    get: (key) => kept.get(key)?.value,
    set(key, value, size = sizeOf(value)) {
      drop(key)
      kept.set(key, { value, size })
      total += size
      dropOldest()
    },
    delete: drop,
    resize(key, size) {
      const entry = kept.get(key)
      if (!entry) return
      total += size - entry.size
      entry.size = size
      dropOldest()
    },
  }
}
