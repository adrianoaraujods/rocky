import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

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

/** What the app asks of the text editor a panel shows, about its file. */
export type OpenEditor = {
  /** Where the file is now. */
  path(): string
  /** The file's name, for messages. */
  name: string
  /** Saves pending edits now; a failure is shown in the tab. */
  flush: () => Promise<void>
  /** Why the last save failed, while its edits are still only here. */
  saveError(): string | undefined
  /**
   * Saves nothing until `release`, for the time files move. Resolves once the
   * save under way, if any, is done.
   */
  hold(): Promise<void>
  release(): void
  /** The file is now at `path`: later saves go there. */
  moveTo(path: string): void
  /**
   * Rocky changed the file itself, to `text`: the editor takes the change and
   * keeps its unsaved edits, its cursor and what can be undone.
   */
  takeRewrite(text: string): void
}

export type AutosaveOptions = {
  /** The file; another one gets nothing of what is pending for this one. */
  path: string
  write: (path: string, text: string) => Promise<void>
  /** Called with the path and text once a save landed. */
  onSaved?: (path: string, text: string) => void
  /** Called with what is saved as the owner unmounts, before it is saved. */
  onLeave?: (path: string, text: string) => void
}

export type Autosave = SaveState &
  Omit<OpenEditor, "name" | "takeRewrite"> & {
    edit: (text: string) => void
    /** The file holds `text` now: pending edits, made on another, are dropped. */
    opened: (text: string) => void
    /** The file holds `text` now, and pending edits on it make `edited`. */
    rebased: (text: string, edited: string) => void
    /** The file's text as last read or saved. */
    fileText: () => string | undefined
  }

/**
 * Saves the latest text through `write` once edits pause, and when the owner
 * unmounts or its file is another one.
 */
export function useAutosave({
  path,
  write,
  onSaved,
  onLeave,
}: AutosaveOptions): Autosave {
  const [state, setState] = useState<SaveState>({ status: "idle" })
  const pending = useRef<string | undefined>(undefined)
  const revision = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const file = useRef<string | undefined>(undefined)
  const failure = useRef<string | undefined>(undefined)
  const writing = useRef<Promise<void>>(Promise.resolve())
  const held = useRef(false)
  const moved = useRef<{ from: string; to: string }>(undefined)
  const live = useRef({ write, onSaved, onLeave })
  useLayoutEffect(() => {
    live.current = { write, onSaved, onLeave }
  }, [write, onSaved, onLeave])

  const place = useCallback(
    () => (moved.current?.from === path ? moved.current.to : path),
    [path],
  )

  const save = useCallback(async () => {
    clearTimeout(timer.current)
    const text = pending.current
    if (text === undefined) return
    const to = place()
    const savingRevision = revision.current
    pending.current = undefined
    setState({ status: "saving" })
    try {
      // The client runs calls in order, so saves land in the order made.
      const written = live.current.write(to, text)
      writing.current = written.catch(() => {})
      await written
      file.current = text
      failure.current = undefined
      setState({
        status: pending.current === undefined ? "saved" : "unsaved",
      })
      live.current.onSaved?.(to, text)
    } catch (cause) {
      if (revision.current === savingRevision) pending.current = text
      failure.current = String(cause)
      setState({ status: "failed", error: String(cause) })
    }
  }, [place])

  const flush = useCallback(async () => {
    if (!held.current) await save()
  }, [save])

  const schedule = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
  }, [flush])

  const edit = useCallback(
    (text: string) => {
      revision.current += 1
      pending.current = text
      setState({ status: "unsaved" })
      schedule()
    },
    [schedule],
  )

  const opened = useCallback((text: string) => {
    revision.current += 1
    clearTimeout(timer.current)
    pending.current = undefined
    failure.current = undefined
    file.current = text
    setState({ status: "idle" })
  }, [])

  const rebased = useCallback(
    (text: string, edited: string) => {
      file.current = text
      if (pending.current !== undefined) edit(edited)
    },
    [edit],
  )

  const hold = useCallback(async () => {
    held.current = true
    await writing.current
  }, [])

  const release = useCallback(() => {
    held.current = false
    if (pending.current !== undefined) schedule()
  }, [schedule])

  const moveTo = useCallback(
    (to: string) => {
      moved.current = { from: path, to }
    },
    [path],
  )

  const fileText = useCallback(() => file.current, [])
  const saveError = useCallback(
    () => (pending.current === undefined ? undefined : failure.current),
    [],
  )

  // Closing the owner saves what is left.
  useEffect(
    () => () => {
      if (pending.current !== undefined)
        live.current.onLeave?.(place(), pending.current)
      void save()
    },
    [save, place],
  )

  return {
    ...state,
    path: place,
    edit,
    flush,
    opened,
    rebased,
    hold,
    release,
    moveTo,
    fileText,
    saveError,
  }
}

/** Hands the editor whose saves are `save` to the app through `saveRef`. */
export function useOpenEditor(
  saveRef: RefObject<OpenEditor | undefined> | undefined,
  name: string,
  save: Autosave,
  takeRewrite: OpenEditor["takeRewrite"],
) {
  const { path, flush, saveError, hold, release, moveTo } = save
  useEffect(() => {
    if (!saveRef) return
    const editor: OpenEditor = {
      path,
      name,
      flush,
      saveError,
      hold,
      release,
      moveTo,
      takeRewrite,
    }
    saveRef.current = editor
    return () => {
      if (saveRef.current === editor) saveRef.current = undefined
    }
  }, [
    saveRef,
    name,
    path,
    flush,
    saveError,
    hold,
    release,
    moveTo,
    takeRewrite,
  ])
}
