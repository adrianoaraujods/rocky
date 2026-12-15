import { useCallback, useEffect, useRef, useState } from "react"

/** How long typing pauses before an edit is saved. */
export const SAVE_DELAY_MS = 400

export type SaveState =
  | { status: "idle" | "unsaved" | "saving" | "saved" }
  | { status: "failed"; error: string }

export function describeSave(state: SaveState): string {
  switch (state.status) {
    case "idle":
      return ""
    case "unsaved":
      return "Unsaved changes"
    case "saving":
      return "Saving…"
    case "saved":
      return "Saved"
    case "failed":
      return `Could not save: ${state.error}`
  }
}

/**
 * Saves the latest text through `write` once edits pause, and when the
 * owner unmounts. `write` identifies what is saved: a new one (another file)
 * flushes what is pending to the old one first. `onSaved` is read at save time.
 */
export function useAutosave(
  write: (text: string) => Promise<void>,
  onSaved?: () => void,
): SaveState & {
  edit: (text: string) => void
  flush: () => Promise<void>
  /** Drops pending edits: the text they were made on was replaced. */
  discard: () => void
} {
  const [state, setState] = useState<SaveState>({ status: "idle" })
  const pending = useRef<string | undefined>(undefined)
  const revision = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const saved = useRef(onSaved)
  useEffect(() => {
    saved.current = onSaved
  }, [onSaved])

  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    const text = pending.current
    if (text === undefined) return
    const savingRevision = revision.current
    pending.current = undefined
    setState({ status: "saving" })
    try {
      // The client runs calls in order, so saves land in the order made.
      await write(text)
      setState({
        status: pending.current === undefined ? "saved" : "unsaved",
      })
      saved.current?.()
    } catch (cause) {
      if (revision.current === savingRevision) pending.current = text
      setState({ status: "failed", error: String(cause) })
    }
  }, [write])

  const edit = useCallback(
    (text: string) => {
      revision.current += 1
      pending.current = text
      setState({ status: "unsaved" })
      clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
    },
    [flush],
  )

  const discard = useCallback(() => {
    revision.current += 1
    clearTimeout(timer.current)
    pending.current = undefined
    setState({ status: "idle" })
  }, [])

  // Closing the owner saves what is left.
  useEffect(
    () => () => {
      void flush()
    },
    [flush],
  )

  return { ...state, edit, flush, discard }
}
