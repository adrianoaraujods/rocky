import { createContext } from "react"

/** A save of a file's text, from when it starts. */
export type TextSave = { text: string }

/**
 * An editor of a text file, as the others that have the same file see it: a file
 * can be open in several tabs of a window.
 */
export type OpenText = {
  /** What names the file, wherever it is now. */
  file(): string
  /** Its text with the edits not saved yet; undefined before it has one. */
  text(): string | undefined
  /** The edits it has to save, and the text of the file they were made on. */
  edits(): { text: string; file: string } | undefined
  /**
   * Shows `text`, which another editor made out of the text this one has. The
   * other has it to save from now on, so this one drops the edits it had. False
   * when it has nothing to show it in.
   */
  borrow(text: string): boolean
  /** The saves that its text was made on, and perhaps not in its file yet. */
  saves(): TextSave[]
  takeSaves(saves: readonly TextSave[]): void
  /** Another editor saved `text`. */
  saved(text: string): void
  /** Another editor found that the file holds `text`. */
  changed(text: string): void
  /** The file still holds `text`: what this editor borrowed was discarded. */
  dropped(text: string): void
  /** Has the edits in `text`, which it borrowed, to save itself. */
  takeOver(text: string): void
}

/**
 * The editors of text files in a window. Those that show the same text of one
 * file go on together: what is typed in one shows in the others at once, and
 * only the last one typed in has the edits to save. Ones whose texts differ meet
 * again as one of them saves.
 */
export class OpenTexts {
  private readonly open = new Set<OpenText>()

  /** `text` is there until the returned call. */
  add(text: OpenText): () => void {
    this.open.add(text)
    return () => void this.open.delete(text)
  }

  private others(own: OpenText): OpenText[] {
    const file = own.file()
    return [...this.open].filter(
      (other) => other !== own && other.file() === file,
    )
  }

  /** The user made `after` out of `before` in `own`. */
  edited(own: OpenText, before: string | undefined, after: string) {
    if (before === undefined) return
    for (const other of this.others(own)) {
      if (other.text() !== before || !other.borrow(after)) continue
      // Its saves have only what is in the text now, and so have those of `own`.
      own.takeSaves(other.saves())
      other.takeSaves(own.saves())
    }
  }

  /**
   * `own` has just opened, with the text of the file: undefined, or the edits
   * that it has yet to get, from an editor that they are now shown in too.
   */
  editsFor(own: OpenText): ReturnType<OpenText["edits"]> {
    for (const other of this.others(own)) {
      const edits = other.edits()
      if (!edits) continue
      own.takeSaves(other.saves())
      return edits
    }
    return undefined
  }

  /** `own` starts a save. */
  saving(own: OpenText, save: TextSave) {
    for (const other of this.others(own))
      if (other.text() === save.text) other.takeSaves([save])
  }

  saved(own: OpenText, text: string) {
    for (const other of this.others(own)) other.saved(text)
  }

  changed(own: OpenText, text: string) {
    for (const other of this.others(own)) other.changed(text)
  }

  /** The edits that made `before` were discarded in `own`: the file has `after`. */
  dropped(own: OpenText, before: string | undefined, after: string) {
    for (const other of this.others(own))
      if (other.text() === before) other.dropped(after)
  }

  /** `own` is gone, and could not save `text`. */
  left(own: OpenText, text: string) {
    this.others(own)
      .find((other) => other.text() === text)
      ?.takeOver(text)
  }
}

export const OpenTextsContext = createContext<OpenTexts | undefined>(undefined)
