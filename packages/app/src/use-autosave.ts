import { FileChangedError } from "@rocky/client"
import {
  type RefObject,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { unanswered } from "./missed-changes.ts"
import { type OpenText, OpenTextsContext, type TextSave } from "./open-texts.ts"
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
export type Taking = {
  takeRewrite: OpenEditor["takeRewrite"]
  /** The file holds `text`, and the editor has no edits of its own. */
  takeFile: (text: string) => void
  /** Whether the editor is there. */
  open: () => boolean
  /**
   * Shows `text`, typed in another editor of the file, which the undo of this
   * one leaves alone. False when there is no editor yet.
   */
  mirror: (text: string) => boolean
}

/** The most saves remembered that got no answer. */
const MOST_SAVES = 50

export type AutosaveOptions = {
  /** The file; another one gets nothing of what is pending for this one. */
  path: string
  /** The file is not one of the vault. */
  outside?: boolean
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
    /** The user changed the text to `text`. */
    edit: (text: string) => void
    /** Whether the text shown is not the file's, whichever editor is to save it. */
    differs: () => boolean
    /**
     * Whether the file holding `text` is no news to the text shown, which was
     * made on it: a save of this editor, or of another one of the file, put it
     * there.
     */
    foreseen: (text: string) => boolean
    /**
     * The editor has just opened: it goes on from the edits that another one of
     * the file has yet to save.
     */
    joined: () => void
    /** Drops the edits, in every editor that shows them. Gives the file's text. */
    discard: () => string | undefined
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
  outside: outsideVault = false,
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
  // Why edits could not be saved in files that were left for another, by path.
  const [leftUnsaved] = useState(() => new Map<string, string>())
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
  // The text shown, while the edits in it are another editor's to save.
  const borrowed = useRef<string>(undefined)
  const madeOn = useRef<TextSave[]>([])
  const texts = use(OpenTextsContext)
  const shared = useRef<OpenText>(undefined)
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

  const textNow = useCallback(
    () =>
      pending.current ??
      borrowed.current ??
      (writes.current > 0 ? lastWritten.current : file.current),
    [],
  )
  const differs = useCallback(
    () =>
      pending.current !== undefined ||
      borrowed.current !== undefined ||
      writes.current > 0,
    [],
  )

  /** The file holds `text`, which a save put there: those before it are over. */
  const reached = useCallback((text: string): boolean => {
    const at = madeOn.current.findIndex((made) => made.text === text)
    if (at === -1) return false
    madeOn.current = madeOn.current.slice(at + 1)
    return true
  }, [])

  const foreseen = useCallback(
    (text: string) => {
      const known = differs()
      if (!reached(text) || !known) return false
      file.current = text
      if (borrowed.current === text) borrowed.current = undefined
      // Nothing else is left to save.
      if (pending.current === text && writes.current === 0) {
        revision.current += 1
        clearTimeout(timer.current)
        pending.current = undefined
        failure.current = undefined
        setState({ status: "idle" })
        settle(true)
      }
      return true
    },
    [differs, reached, settle],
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
    const making: TextSave = { text }
    shared.current?.takeSaves([making])
    if (shared.current) texts?.saving(shared.current, making)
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
      reached(text)
      if (borrowed.current === text) borrowed.current = undefined
      setState({
        status: pending.current === undefined ? "saved" : "unsaved",
      })
      // One written without a change made meanwhile is only a step: the save
      // with both comes next.
      if (rebases.current === savingRebases) {
        if (shared.current) texts?.saved(shared.current, text)
        live.current.onSaved?.(to, text)
      }
    } catch (cause) {
      if (cause instanceof FileChangedError) changed = cause.text
      // The editor has another file by now, and this is no text of that one.
      if (pathNow.current !== path) {
        let reason = String(cause)
        if (changed !== undefined) {
          const merging = saveMerged(put, to, base ?? text, text, changed)
          writing.current = merging.then(nothing, nothing)
          try {
            const saved = await merging
            live.current.onSaved?.(to, saved)
            return false
          } catch (later) {
            reason = String(later)
          }
        }
        leftUnsaved.set(path, reason)
        return false
      }
      if (revision.current === savingRevision) pending.current = text
      // Another editor has these edits by now, and tells of its own saves.
      if (borrowed.current !== undefined) setState({ status: "idle" })
      else if (changed === undefined) {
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
    if (!foreseen(changed)) {
      const { current: editor } = taking
      if (editor) editor.takeRewrite(changed, "edits")
      else rebase.current(changed, "edits")
      if (shared.current) texts?.changed(shared.current, changed)
    }
    return held.current === undefined
  }, [path, place, settle, texts, foreseen, reached, leftUnsaved])

  const save = useCallback(async () => {
    while (await saveOnce());
  }, [saveOnce])

  const flush = useCallback(async () => {
    while (coming.current) await coming.current
    if (held.current) return
    await save()
    // One that found its file changed is followed by another.
    for (let last; last !== writing.current; ) {
      last = writing.current
      await last
    }
  }, [save])

  const schedule = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
  }, [flush])

  /** Has `text` to save. */
  const keepEdits = useCallback(
    (text: string) => {
      revision.current += 1
      pending.current = text
      borrowed.current = undefined
      setState({ status: "unsaved" })
      schedule()
      live.current.onEdit?.()
    },
    [schedule],
  )
  const edit = useCallback(
    (text: string) => {
      const before = textNow()
      keepEdits(text)
      if (shared.current) texts?.edited(shared.current, before, text)
    },
    [keepEdits, textNow, texts],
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
      borrowed.current = undefined
      madeOn.current = []
      failure.current = undefined
      file.current = text
      setState({ status: "idle" })
      settle(true)
    },
    [settle],
  )

  const joined = useCallback(() => {
    if (!shared.current || differs()) return
    const edits = texts?.editsFor(shared.current)
    if (!edits || !taking.current?.mirror(edits.text)) return
    file.current = edits.file
    borrowed.current = edits.text
  }, [differs, texts])

  const discard = useCallback(() => {
    const { current: text } = file
    if (text === undefined) return undefined
    const before = textNow()
    opened(text)
    if (shared.current) texts?.dropped(shared.current, before, text)
    return text
  }, [opened, textNow, texts])

  const rebased = useCallback(
    (text: string, of: ChangeOf, edited?: string) => {
      const before = file.current ?? text
      rebases.current += 1
      file.current = text
      // A save under way writes over the change: one with both follows it.
      const ours =
        pending.current ??
        (writes.current > 0 ? lastWritten.current : undefined)
      // The editor that has them to save makes the same change to them.
      if (borrowed.current !== undefined)
        borrowed.current =
          edited ?? mergedText(before, borrowed.current, text, of)
      else if (ours !== undefined)
        keepEdits(edited ?? mergedText(before, ours, text, of))
    },
    [keepEdits],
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
        if (file.current === text || foreseen(text)) return text
        const { current: editor } = taking
        const edited = differs()
        if (edited && editor) editor.takeRewrite(text, "edits")
        else if (edited) rebased(text, "edits")
        else {
          opened(text)
          editor?.takeFile(text)
        }
        // At once, so that what is typed next in either is typed in both.
        if (shared.current) texts?.changed(shared.current, text)
        return text
      }
    },
    [differs, foreseen, opened, place, rebased, texts],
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

  useLayoutEffect(() => {
    if (!texts) return
    const text: OpenText = {
      file: () => (outsideVault ? `outside:${place()}` : place()),
      text: textNow,
      edits() {
        if (borrowed.current !== undefined || !taking.current?.open())
          return undefined
        const edited = differs() ? textNow() : undefined
        return edited === undefined || file.current === undefined
          ? undefined
          : { text: edited, file: file.current }
      },
      borrow(next) {
        if (!taking.current?.mirror(next)) return false
        revision.current += 1
        clearTimeout(timer.current)
        pending.current = undefined
        failure.current = undefined
        borrowed.current = next
        setState({ status: "idle" })
        settle(true)
        return true
      },
      saves: () => madeOn.current,
      takeSaves(theirs) {
        const known = new Set(madeOn.current)
        madeOn.current = [
          ...madeOn.current,
          ...theirs.filter((one) => !known.has(one)),
        ].slice(-MOST_SAVES)
      },
      saved(next) {
        if (file.current === next || foreseen(next)) return
        const { current: editor } = taking
        // What it borrowed is in the other's text, or its next one.
        if (borrowed.current !== undefined && editor) {
          opened(next)
          editor.mirror(next)
        } else editor?.takeRewrite(next, "edits")
      },
      changed(next) {
        const { current: editor } = taking
        // One about to open does so with what the file has by then.
        if (!editor?.open() || file.current === next) return
        if (!foreseen(next)) editor.takeRewrite(next, "edits")
      },
      dropped(next) {
        opened(next)
        taking.current?.mirror(next)
      },
      takeOver: keepEdits,
    }
    shared.current = text
    return texts.add(text)
  }, [
    texts,
    outsideVault,
    place,
    textNow,
    differs,
    foreseen,
    opened,
    settle,
    keepEdits,
  ])

  const unsaved = useCallback(
    () => pending.current !== undefined || writes.current > 0 || outside(),
    [outside],
  )

  // Closing the owner saves what is left.
  useEffect(() => {
    // Those kept from here on are for the next time the file is left.
    leftUnsaved.delete(path)
    const { current: own } = shared
    return () => {
      settle(false)
      coming.current = undefined
      refuse(undefined)
      const text =
        pending.current ??
        // Under way: when it fails, nothing else has the text.
        (writes.current > 0 && borrowed.current === undefined
          ? lastWritten.current
          : undefined)
      if (text === undefined) return
      clearTimeout(timer.current)
      const saved = held.current ? held.current.done.then(flush) : flush()
      const outcome = saved.then(() => {
        const error =
          pathNow.current === path ? saveError() : leftUnsaved.get(path)
        if (error !== undefined && own) texts?.left(own, text)
        return error
      })
      live.current.onLeave?.(place(), text, outcome)
    }
  }, [flush, leftUnsaved, path, place, refuse, saveError, settle, texts])

  return {
    ...state,
    path: place,
    edit,
    differs,
    foreseen,
    joined,
    discard,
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
  taking: Taking,
) {
  const { takeRewrite } = taking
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
    shownBy(taking)
    return () => shownBy(undefined)
  }, [shownBy, taking])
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
