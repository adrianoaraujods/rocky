/** Why a tab cannot go away yet: what it holds is not in its file. */
import { FrameSaveError, StillSavingError } from "./plugin-frame.tsx"
import { messageOf } from "./tab-state.tsx"
import type { OpenEditor } from "./use-autosave.ts"

/** How long closing the window, or a tab, waits before it says it cannot. */
const LEAVE_TIMEOUT_MS = 3000

export const stillSaving = (name: string) => `${name} is still being saved.`

export const notSaved = (name: string, error: string) =>
  `${name} could not be saved: ${error}`

/** Why what a tab holds is not in its file. */
export type NotSaved = {
  reason: string
  /** What becomes of it: nothing once it is saved, dropped, or gone. */
  next: Promise<NotSaved | undefined>
}

/** A tab that stays because of what it holds. */
export type KeptTab = {
  tabId: string
  problem: NotSaved
  /** The plugin whose turning off it outlived: once saved, it closes. */
  outlived?: string
  /** Its note is behind another tab, which keeps the edits. */
  covered?: boolean
}

export const never = new Promise<undefined>(() => {})

/** Why `editor` has edits that are not in its file, if it has. */
export function editorProblem(editor: OpenEditor): NotSaved | undefined {
  const error = editor.saveError()
  if (error === undefined && !editor.unsaved()) return undefined
  return {
    reason:
      error === undefined
        ? stillSaving(editor.name)
        : notSaved(editor.name, error),
    next: editor
      .settled()
      .then((here) => (here ? editorProblem(editor) : undefined)),
  }
}

/** Why the page in the tab `name` did not save: `cause`, from its flush. */
export function frameProblem(name: string, cause: unknown): NotSaved {
  if (cause instanceof StillSavingError)
    return {
      reason: stillSaving(name),
      next: cause.saved.then(
        () => undefined,
        (why: unknown) => frameProblem(name, why),
      ),
    }
  return {
    reason: notSaved(name, messageOf(cause)),
    next:
      cause instanceof FrameSaveError
        ? cause.saved.then(() => undefined)
        : never,
  }
}

/** What to tell of a tab that stays, although its plugin is off with `off`. */
export function keptText(
  { problem: { reason } }: KeptTab,
  off = false,
): string {
  if (!off) return reason
  const sentence = reason.endsWith(".") ? reason : `${reason}.`
  return `${sentence} Its plugin was turned off: the tab closes once your edits are saved or discarded.`
}

/** `work`, or `late` when it takes longer than one may wait for it. */
export function inTime<T>(
  work: Promise<T>,
  late: T,
  limitMs = LEAVE_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(late), limitMs)
  })
  return Promise.race([work, limit]).finally(() => clearTimeout(timer))
}
