import { FileChangedError } from "@rocky/client"
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { unanswered } from "./missed-changes.ts"
import { type ChangeOf, mergedText } from "./text-merge.ts"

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

const nothing = () => {}

/** What the app asks of the text editor a panel shows, about its file. */
export type OpenEditor = {
  /** Where the file is now. */
  path(): string
  /** The file's name, for messages. */
  name: string
  /**
   * Saves pending edits now, and waits for a save under way too; a failure is
   * shown in the tab.
   */
  flush: () => Promise<void>
  /** Why the last save failed, while its edits are still only here. */
  saveError(): string | undefined
  /** The text now, with edits that are not in the file; undefined before it has one. */
  text(): string | undefined
  /** Whether it has edits that are not in the file, or not yet. */
  unsaved(): boolean
  /**
   * Makes an edit of what is typed in a field beside the text and not entered
   * yet, which nothing else counts as one. For when the tab may go away.
   */
  enterField(): void
  /**
   * Whether an edit, or what is typed in such a field, is not in its text
   * either: see `upcoming`.
   */
  outsideText(): boolean
  /**
   * Done when the next save has ended, well or not, or its edits are dropped;
   * false once the editor is gone.
   */
  settled(): Promise<boolean>
  /**
   * Saves nothing until `release`, for the time files move. Resolves once the
   * save under way, if any, is done.
   */
  hold(): Promise<void>
  release(): void
  /** The file is now at `path`: later saves go there. */
  moveTo(path: string): void
  /**
   * Rocky changed the file, to `text`, itself or from another tab: the editor
   * takes the change `of` its links or text, and keeps its unsaved edits, its cursor and what can be undone.
   */
  takeRewrite(text: string, of: ChangeOf): void
  /**
   * The file holds `text`: a save that seemed to fail did write it. Only what
   * was edited since is still to be saved. False when it was no save of this
   * editor's.
   */
  saveLanded(text: string): boolean
  /**
   * Another program or window changed the file: the editor takes the text that
   * `read` gives of it, and keeps its unsaved edits. Resolves to that text.
   */
  reread(read: (path: string) => Promise<string>): Promise<string>
}

/** How an editor shows what became of its file. */
type Taking = {
  takeRewrite: OpenEditor["takeRewrite"]
  /** The file holds `text`, and the editor has no edits of its own. */
  takeFile: (text: string) => void
}

export type AutosaveOptions = {
  /** The file; another one gets nothing of what is pending for this one. */
  path: string
  /**
   * Saves `text`, made on `base`. Rejects with `FileChangedError` when the
   * file holds something else by now: the text is then merged into that.
   */
  write: (path: string, text: string, base?: string) => Promise<void>
  /** Called with every edit, before it is saved. */
  onEdit?: () => void
  /** Called with the path and text once a save landed. */
  onSaved?: (path: string, text: string) => void
  /**
   * Called with what is still to be saved as the owner unmounts. `saved` is
   * done when that was tried, with the reason when it failed.
   */
  onLeave?: (
    path: string,
    text: string,
    saved: Promise<string | undefined>,
  ) => void
}

export type Autosave = SaveState &
  Omit<OpenEditor, "name" | "takeRewrite"> & {
    edit: (text: string) => void
    /** The file holds `text` now: pending edits, made on another, are dropped. */
    opened: (text: string) => void
    /**
     * Rocky changed the file to `text`. The same change is made to edits that
     * are pending or being saved, or was made already and gave `edited`.
     */
    rebased: (text: string, of: ChangeOf, edited?: string) => void
    /** Goes on with `text`, which an owner before this one had yet to save. */
    resume: (text: string) => void
    /** The file holds `text` now, perhaps as that owner did save it. */
    landed: (text: string) => void
    /** The file's text as last read or saved. */
    fileText: () => string | undefined
    /**
     * An edit made beside the text, such as in the properties panel, which `edit` gets once `work` is done. Until then the file is not
     * saved, and neither is it when `work` fails. A later one includes it.
     */
    upcoming: (work: Promise<void>) => void
    /** What enters the text typed in a field beside the text, while there is any. */
    fieldTyped: (enter: (() => void) | undefined) => void
    /** Why such an edit could not be made, until a later one is. */
    refused: string | undefined
    /** Gives up the edit that was refused. */
    dropRefused: () => void
    /** Has the editor that shows the text take what changes in the file. */
    shownBy: (taking: Taking | undefined) => void
  }

/**
 * Saves `text`, made on `base`, in a file that has the text `changed` now.
 * Resolves to what the file then has.
 */
async function saveMerged(
  write: AutosaveOptions["write"],
  path: string,
  base: string,
  text: string,
  changed: string,
): Promise<string> {
  const merged = mergedText(base, text, changed, "edits")
  try {
    await write(path, merged, changed)
    return merged
  } catch (cause) {
    if (!(cause instanceof FileChangedError)) throw cause
    return saveMerged(write, path, changed, merged, cause.text)
  }
}

/**
 * Saves the latest text through `write` once edits pause, and when the owner
 * unmounts or its file is another one.
 */
export function useAutosave({
  path,
  write,
  onEdit,
  onSaved,
  onLeave,
}: AutosaveOptions): Autosave {
  const [state, setState] = useState<SaveState>({ status: "idle" })
  const pending = useRef<string | undefined>(undefined)
  const revision = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const file = useRef<string | undefined>(undefined)
  const failure = useRef<string | undefined>(undefined)
  // Texts that the file may have, since the save of them got no answer.
  const maybeWritten = useRef(new Set<string>())
  const writing = useRef<Promise<void>>(Promise.resolve())
  const writes = useRef(0)
  const lastWritten = useRef<string>(undefined)
  const rebases = useRef(0)
  const settling = useRef(new Set<(here: boolean) => void>())
  const held = useRef<{ done: Promise<void>; end: () => void }>(undefined)
  const resumed = useRef<{ on: string | undefined; text: string }>(undefined)
  const moved = useRef<{ from: string; to: string }>(undefined)
  const coming = useRef<Promise<void>>(undefined)
  const refusal = useRef<string>(undefined)
  const field = useRef<() => void>(undefined)
  const [refused, setRefused] = useState<string>()
  const taking = useRef<Taking>(undefined)
  const rebase = useRef<Autosave["rebased"]>(nothing)
  const saves = useRef(0)
  const pathNow = useRef(path)
  useLayoutEffect(() => {
    pathNow.current = path
  }, [path])
  const live = useRef({ write, onEdit, onSaved, onLeave })
  useLayoutEffect(() => {
    live.current = { write, onEdit, onSaved, onLeave }
  }, [write, onEdit, onSaved, onLeave])

  const place = useCallback(
    () => (moved.current?.from === path ? moved.current.to : path),
    [path],
  )

  const settle = useCallback((here: boolean) => {
    const waiting = [...settling.current]
    settling.current.clear()
    for (const done of waiting) done(here)
  }, [])
  const settled = useCallback(
    () => new Promise<boolean>((done) => settling.current.add(done)),
    [],
  )

  /**
   * Saves what is pending. True when the file had changed, so that the edits,
   * made on the change as well now, are still to be saved.
   */
  const saveOnce = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current)
    const text = pending.current
    if (text === undefined) return false
    const to = place()
    const savingRevision = revision.current
    const savingRebases = rebases.current
    // What the file has once the save before this one, if any, has landed.
    const base = writes.current > 0 ? lastWritten.current : file.current
    pending.current = undefined
    writes.current += 1
    saves.current += 1
    lastWritten.current = text
    setState({ status: "saving" })
    const { write: put } = live.current
    let changed: string | undefined
    try {
      // The client runs calls in order, so saves land in the order made.
      const written = put(to, text, base)
      writing.current = written.catch(() => {})
      await written
      if (pathNow.current !== path) {
        live.current.onSaved?.(to, text)
        return false
      }
      file.current = text
      failure.current = undefined
      maybeWritten.current.clear()
      setState({
        status: pending.current === undefined ? "saved" : "unsaved",
      })
      // One written without a change made meanwhile is only a step: the save
      // with both comes next.
      if (rebases.current === savingRebases) live.current.onSaved?.(to, text)
    } catch (cause) {
      if (cause instanceof FileChangedError) changed = cause.text
      // The editor has another file by now, and this is no text of that one.
      if (changed !== undefined && pathNow.current !== path) {
        const saved = await saveMerged(put, to, base ?? text, text, changed)
        live.current.onSaved?.(to, saved)
        return false
      }
      if (revision.current === savingRevision) pending.current = text
      if (changed === undefined) {
        failure.current = String(cause)
        if (unanswered(cause)) maybeWritten.current.add(text)
        setState({ status: "failed", error: String(cause) })
      }
    } finally {
      writes.current -= 1
      settle(true)
    }
    // A later save, on its way already, finds the change as well.
    if (changed === undefined || writes.current > 0) return false
    const { current: editor } = taking
    if (editor) editor.takeRewrite(changed, "edits")
    else rebase.current(changed, "edits")
    return held.current === undefined
  }, [path, place, settle])

  const save = useCallback(async () => {
    while (await saveOnce());
  }, [saveOnce])

  const flush = useCallback(async () => {
    while (coming.current) await coming.current
    if (held.current) return
    await save()
    await writing.current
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
      live.current.onEdit?.()
    },
    [schedule],
  )

  const refuse = useCallback((reason: string | undefined) => {
    refusal.current = reason
    setRefused(reason)
  }, [])

  const upcoming = useCallback(
    (work: Promise<void>) => {
      const end = (reason?: string) => {
        if (coming.current !== done) return
        coming.current = undefined
        refuse(reason)
        settle(true)
      }
      const done: Promise<void> = work.then(
        () => end(),
        (cause: unknown) =>
          end(cause instanceof Error ? cause.message : String(cause)),
      )
      coming.current = done
      live.current.onEdit?.()
    },
    [refuse, settle],
  )

  const fieldTyped = useCallback((enter: (() => void) | undefined) => {
    field.current = enter
  }, [])
  const enterField = useCallback(() => {
    const enter = field.current
    // Once: the field tells of it again if more is typed.
    field.current = undefined
    enter?.()
  }, [])

  const dropRefused = useCallback(() => {
    refuse(undefined)
    settle(true)
  }, [refuse, settle])

  const opened = useCallback(
    (text: string) => {
      revision.current += 1
      clearTimeout(timer.current)
      pending.current = undefined
      failure.current = undefined
      file.current = text
      setState({ status: "idle" })
      settle(true)
    },
    [settle],
  )

  const rebased = useCallback(
    (text: string, of: ChangeOf, edited?: string) => {
      const before = file.current ?? text
      rebases.current += 1
      file.current = text
      // A save under way writes over the change: one with both follows it.
      const ours =
        pending.current ??
        (writes.current > 0 ? lastWritten.current : undefined)
      if (ours !== undefined) edit(edited ?? mergedText(before, ours, text, of))
    },
    [edit],
  )

  useLayoutEffect(() => {
    rebase.current = rebased
  }, [rebased])

  const resume = useCallback(
    (text: string) => {
      resumed.current = { on: file.current, text }
      edit(text)
    },
    [edit],
  )

  const landed = useCallback(
    (text: string) => {
      const from = resumed.current
      if (from?.text !== text || file.current !== from.on) return
      if (pending.current === text) opened(text)
      else file.current = text
    },
    [opened],
  )

  const saveLanded = useCallback(
    (text: string) => {
      const own = maybeWritten.current.has(text)
      if (pending.current === text) opened(text)
      else if (own) file.current = text
      else return false
      maybeWritten.current.clear()
      return true
    },
    [opened],
  )

  const reread = useCallback(
    async (read: (path: string) => Promise<string>) => {
      for (;;) {
        while (held.current) await held.current.done
        await writing.current
        const before = [saves.current, rebases.current]
        const text = await read(place())
        // One saved or changed meanwhile may be newer than what was read.
        if (
          held.current ||
          writes.current > 0 ||
          before[0] !== saves.current ||
          before[1] !== rebases.current
        )
          continue
        if (file.current === text) return text
        const { current: editor } = taking
        const edited = pending.current !== undefined
        if (edited && editor) editor.takeRewrite(text, "edits")
        else if (edited) rebased(text, "edits")
        else {
          opened(text)
          editor?.takeFile(text)
        }
        return text
      }
    },
    [opened, place, rebased],
  )
  const shownBy = useCallback((editor: Taking | undefined) => {
    taking.current = editor
  }, [])

  const hold = useCallback(async () => {
    let end: () => void = nothing
    const done = new Promise<void>((resolve) => {
      end = resolve
    })
    held.current = { done, end }
    await writing.current
  }, [])

  const release = useCallback(() => {
    held.current?.end()
    held.current = undefined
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
    () =>
      refusal.current ??
      (pending.current === undefined ? undefined : failure.current),
    [],
  )
  const outside = useCallback(
    () => coming.current !== undefined || refusal.current !== undefined,
    [],
  )
  const outsideText = useCallback(
    () => outside() || field.current !== undefined,
    [outside],
  )

  const textNow = useCallback(
    () =>
      pending.current ??
      (writes.current > 0 ? lastWritten.current : file.current),
    [],
  )
  const unsaved = useCallback(
    () => pending.current !== undefined || writes.current > 0 || outside(),
    [outside],
  )

  // Closing the owner saves what is left.
  useEffect(
    () => () => {
      settle(false)
      coming.current = undefined
      refuse(undefined)
      const text =
        pending.current ??
        // Under way: when it fails, nothing else has the text.
        (writes.current > 0 ? lastWritten.current : undefined)
      if (text === undefined) return
      clearTimeout(timer.current)
      const saved = held.current ? held.current.done.then(flush) : flush()
      live.current.onLeave?.(place(), text, saved.then(saveError))
    },
    [flush, place, refuse, saveError, settle],
  )

  return {
    ...state,
    path: place,
    edit,
    flush,
    opened,
    rebased,
    resume,
    landed,
    hold,
    release,
    moveTo,
    saveLanded,
    reread,
    shownBy,
    fileText,
    saveError,
    text: textNow,
    unsaved,
    outsideText,
    settled,
    upcoming,
    fieldTyped,
    enterField,
    refused,
    dropRefused,
  }
}

/** Hands the editor whose saves are `save` to the app through `saveRef`. */
export function useOpenEditor(
  saveRef: RefObject<OpenEditor | undefined> | undefined,
  name: string,
  save: Autosave,
  takeRewrite: OpenEditor["takeRewrite"],
  takeFile: Taking["takeFile"] = nothing,
) {
  const {
    path,
    flush,
    saveError,
    text,
    unsaved,
    enterField,
    outsideText,
    settled,
    hold,
    release,
    moveTo,
    saveLanded,
    reread,
    shownBy,
  } = save
  useEffect(() => {
    shownBy({ takeRewrite, takeFile })
    return () => shownBy(undefined)
  }, [shownBy, takeRewrite, takeFile])
  useEffect(() => {
    if (!saveRef) return
    const editor: OpenEditor = {
      path,
      name,
      flush,
      saveError,
      text,
      unsaved,
      enterField,
      outsideText,
      settled,
      hold,
      release,
      moveTo,
      saveLanded,
      reread,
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
    text,
    unsaved,
    enterField,
    outsideText,
    settled,
    hold,
    release,
    moveTo,
    saveLanded,
    reread,
    takeRewrite,
  ])
}
