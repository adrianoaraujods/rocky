/**
 * The drawing file the plugin edits: Excalidraw's own `.excalidraw` JSON, so a
 * file made here opens in Excalidraw anywhere and one made there opens here.
 * This module is the pure part (no Excalidraw, no frame), tested on its own.
 */

/** What Excalidraw is given to start from. */
export type SceneData = {
  elements?: readonly unknown[]
  appState?: Record<string, unknown>
  files?: Record<string, unknown>
}

/**
 * The scene in `text`: nothing for an empty file (a new drawing), the scene
 * for Excalidraw's JSON. Anything else throws, so the plugin never opens a
 * file it would overwrite with an empty drawing.
 */
export function parseDrawing(text: string): SceneData | undefined {
  if (text.trim() === "") return undefined
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error("The file is not an Excalidraw drawing (it is not JSON).")
  }
  if (
    typeof data !== "object" ||
    data === null ||
    (data as { type?: unknown }).type !== "excalidraw" ||
    !Array.isArray((data as { elements?: unknown }).elements)
  ) {
    throw new Error("The file is not an Excalidraw drawing.")
  }
  const { elements, appState, files } = data as SceneData
  return { elements, appState, files }
}

/** The link the element `id` has in a drawing's file. */
export function linkIn(
  scene: SceneData | undefined,
  id: string,
): string | undefined {
  const element = scene?.elements?.find(
    (one) => (one as { id?: unknown }).id === id,
  )
  const link = (element as { link?: unknown } | undefined)?.link
  return typeof link === "string" ? link : undefined
}

/** Saves a drawing a little after the last change, never the same text twice. */
export type Saver = {
  /**
   * The drawing changed; it is saved once the changes stop. `read` gives its
   * text, and is only called then: writing out a large drawing takes a while,
   * and a stroke is dozens of changes. With the `version` it had before, the
   * drawing is as it was, and there is nothing to save.
   */
  change(read: () => string, version?: string): void
  /** Saves now what is waiting, if anything. */
  flush(): Promise<void>
}

/**
 * Excalidraw reports a change when it mounts and for things that are not
 * edits (a selection, a scroll). The first text seen is the file as loaded,
 * and only text that differs from the last one saved is written, after
 * `delayMs` without another change. A failed write is tried again with the
 * next change or flush, or at once with an edit made meanwhile.
 */
export function createSaver(options: {
  write: (text: string) => Promise<void>
  /** Told when a save fails, or succeeds again. */
  onError?: (error: Error | undefined) => void
  /** Told whether something waits to be saved, or is being saved. */
  onUnsaved?: (unsaved: boolean) => void
  delayMs: number
}): Saver {
  const { write, onError, onUnsaved, delayMs } = options
  let saved: string | undefined
  let seen: string | undefined
  let waiting: (() => string) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> | undefined

  const run = async () => {
    while (waiting !== undefined) {
      const read = waiting
      waiting = undefined
      try {
        const text = read()
        if (text === saved) {
          onError?.(undefined)
          continue
        }
        await write(text)
        saved = text
        onError?.(undefined)
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause))
        onError?.(error)
        // A newer edit supersedes the one that failed; otherwise it stays.
        if (waiting !== undefined) continue
        waiting = read
        throw error
      }
    }
  }

  const save = (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (inFlight)
      return inFlight.then(() => (waiting === undefined ? undefined : save()))
    inFlight = run().finally(() => {
      inFlight = undefined
      if (waiting === undefined) onUnsaved?.(false)
    })
    return inFlight
  }

  return {
    change(read, version) {
      const same = version !== undefined && version === seen
      seen = version
      if (saved === undefined) {
        saved = read()
        return
      }
      // What failed to save waits still, and is tried again.
      if (same && waiting === undefined) return
      waiting = read
      onUnsaved?.(true)
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => void save().catch(() => {}), delayMs)
    },
    flush: save,
  }
}
