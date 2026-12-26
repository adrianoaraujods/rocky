/** Saves a document a little after the last change, never the same one twice. */
export type Saver<T> = {
  /** The document as the editor reports it; saved once the changes stop. */
  change(document: T): void
  /** Saves now what is waiting, if anything; rejects when it cannot. */
  flush(): Promise<void>
}

/**
 * The editor reports commands that are not edits (a selection, a scroll). The
 * first document seen is the file as loaded, and a document is written only
 * when its `key` differs from the last one saved, after `delayMs` without
 * another change. Writes run one after another, so an older document never
 * lands on a newer one; a failed write is tried again with the next change or
 * flush.
 */
export function createSaver<T>(options: {
  /** What makes two documents the same (their JSON, say). */
  key: (document: T) => string
  write: (document: T) => Promise<void>
  /** Told when a save fails, or succeeds again. */
  onError?: (error: Error | undefined) => void
  /** Told whether something waits to be saved, or is being saved. */
  onUnsaved?: (unsaved: boolean) => void
  delayMs: number
}): Saver<T> {
  const { key, write, onError, onUnsaved, delayMs } = options
  let saved: string | undefined
  let waiting: { document: T; key: string } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> | undefined

  const run = async () => {
    while (waiting !== undefined) {
      const next = waiting
      waiting = undefined
      if (next.key === saved) {
        onError?.(undefined)
        continue
      }
      try {
        await write(next.document)
        saved = next.key
        onError?.(undefined)
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause))
        onError?.(error)
        // A newer change supersedes the one that failed; otherwise it stays.
        if (waiting !== undefined) continue
        waiting = next
        throw error
      }
    }
  }

  const save = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (inFlight) {
      return inFlight.then(() => (waiting === undefined ? undefined : save()))
    }
    inFlight = run().finally(() => {
      inFlight = undefined
      if (waiting === undefined) onUnsaved?.(false)
    })
    return inFlight
  }

  return {
    change(document) {
      const documentKey = key(document)
      if (saved === undefined) {
        saved = documentKey
        return
      }
      if (documentKey === saved && waiting === undefined && !inFlight) return
      waiting = { document, key: documentKey }
      onUnsaved?.(true)
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => void save().catch(() => {}), delayMs)
    },
    flush: save,
  }
}

/**
 * Saves for a page about to go away: a large workbook takes long enough to
 * write that more may be typed meanwhile, which is then saved too.
 */
export async function saveUntilNothingLeft(sheet: {
  save: () => Promise<void>
  /** Whether there is an edit that `save` has not seen. */
  isEdited: () => boolean
}): Promise<void> {
  do await sheet.save()
  while (sheet.isEdited())
}
