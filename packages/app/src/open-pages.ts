import { createContext } from "react"

/**
 * A plugin's page with a file, as the others that have the same file see it. A
 * page reads and saves its file whole.
 */
export type OpenPage = {
  /** What names the file, wherever it is now. */
  file(): string
  /** Shows what the file has now, if that is not what it shows. */
  readAgain(): Promise<void>
  /** Saves its edits now. */
  flush(): Promise<void>
  /** Whether it takes no edits, while another page has some to save. */
  wait(waits: boolean): void
}

type State = { edits: boolean; waits: boolean }

/**
 * The pages of plugins in a window, which can have one file open more than once.
 * Only one of those takes edits at a time: a page would write over what another
 * one saved. So while one has edits, the others wait, and then show the file as
 * it is by then.
 */
export class OpenPages {
  private readonly open = new Map<OpenPage, State>()

  /** `page` is there until the returned call. */
  add(page: OpenPage): () => void {
    const waits = this.editing(page) !== undefined
    this.open.set(page, { edits: false, waits })
    if (waits) page.wait(true)
    return () => {
      const { edits } = this.open.get(page) ?? {}
      this.open.delete(page)
      if (edits) this.release(page.file())
    }
  }

  private editing(page: OpenPage): OpenPage | undefined {
    return this.withFile(page.file()).find(
      ([other, { edits }]) => other !== page && edits,
    )?.[0]
  }

  private withFile(file: string): [OpenPage, State][] {
    return [...this.open].filter(([page]) => page.file() === file)
  }

  /** Whether `page` has edits that are not in its file. */
  edits(page: OpenPage, edits: boolean) {
    const state = this.open.get(page)
    if (!state || state.edits === edits) return
    state.edits = edits
    if (!edits) return this.release(page.file())
    for (const [other, its] of this.withFile(page.file())) {
      // One with edits of its own has them to save.
      if (other === page || its.edits || its.waits) continue
      its.waits = true
      other.wait(true)
    }
  }

  private release(file: string) {
    const isEdited = () => this.withFile(file).some(([, { edits }]) => edits)
    for (const [page, state] of this.withFile(file)) {
      if (!state.waits) continue
      const goOn = () => {
        if (isEdited() || !state.waits) return
        state.waits = false
        page.wait(false)
      }
      if (isEdited()) return
      // One that cannot read it now saves nothing over what it does not know.
      page.readAgain().then(goOn, goOn)
    }
  }

  /** Has the page that `page` waits for save, so that `page` can go on. */
  async takeTurn(page: OpenPage) {
    await this.editing(page)?.flush()
  }
}

export const OpenPagesContext = createContext<OpenPages | undefined>(undefined)
