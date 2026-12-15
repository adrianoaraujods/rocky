/** Saves a document a little after the last change, never the same one twice. */
export type Saver<T> = {
  /** The document as the editor reports it; saved once the changes stop. */
  change(document: T): void
  /** Saves now what is waiting, if anything. */
  flush(): Promise<void>
}

/**
 * The editor reports commands that are not edits (a selection, a scroll). The
 * first document seen is the file as loaded, and a document is written only
 * when its `key` differs from the last one saved, after `delayMs` without
 * another change. Writes run one after another, so an older document never
 * lands on a newer one; a failed write is tried again with the next change.
 */
export function createSaver<T>(options: {
  /** What makes two documents the same (their JSON, say). */
  key: (document: T) => string
  write: (document: T) => Promise<void>
  /** Told when a save fails, or succeeds again. */
  onError?: (error: Error | undefined) => void
  delayMs: number
}): Saver<T> {
  const { key, write, onError, delayMs } = options
  let saved: string | undefined
  let waiting: { document: T; key: string } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain: Promise<void> = Promise.resolve()

  const save = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    const next = waiting
    waiting = undefined
    if (next === undefined || next.key === saved) return chain
    chain = chain.then(async () => {
      try {
        await write(next.document)
        saved = next.key
        onError?.(undefined)
      } catch (cause) {
        onError?.(cause instanceof Error ? cause : new Error(String(cause)))
      }
    })
    return chain
  }

  return {
    change(document) {
      const documentKey = key(document)
      if (saved === undefined) {
        saved = documentKey
        return
      }
      waiting = { document, key: documentKey }
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => void save(), delayMs)
    },
    flush: save,
  }
}
